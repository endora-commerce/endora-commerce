import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AdminI18nTranslatePort,
  AdminNotificationErasurePort,
  CustomerAccountReadPort,
  LanguageReadPort,
  OrderReadPort,
  OrganizationDetailsPort,
  PersonalOrganizationCheckPort,
  QuoteRequestReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import type { AuditRedactionPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { makeEraseDeclineReasonsCommand } from '../commands/erase-decline-reasons.command.js';
import {
  makeErasePersonalOpportunityTextsCommand,
  PERSONAL_TEXT_ERASURE_RULES_VERSION,
} from '../commands/erase-personal-opportunity-texts.command.js';
import { TYPED_REASON_TRIGGERS } from '../domain/opportunity-text-erasure.js';
import {
  QUOTE_TRIGGER_SENTENCES,
  quoteTriggerSentenceIn,
  type QuoteTriggerTranslate,
} from '../domain/quote-trigger-sentences.js';
import { eraseReminderNameWithin } from './crm-notifier.js';
import { CRM_AUDIT_REDACTION_KEEP_KEYS } from './opportunity-audit-state.js';

/** Opportunities taken per transaction. */
export const PERSONAL_TEXT_ERASURE_BATCH = 100;
/** Organizations, and status changes, the daily pass reads at once. */
export const TEXT_ERASURE_PAGE = 500;

export const OPPORTUNITY_TEXT_ERASURE_REASON = 'crm: erase the texts of an anonymised customer account';

const FIRST_ID = '00000000-0000-0000-0000-000000000000';
const marks = (count: number): string => Array.from({ length: count }, () => '?').join(', ');

/** Opportunities the current rules have not been applied to; the ones done but for the bell are taken while the bell is there. */
const NOT_DONE = `coalesce("personal_texts_erased_version", 0) < ${PERSONAL_TEXT_ERASURE_RULES_VERSION}`;
const stillDue = (bellPresent: boolean): string => (bellPresent ? `(${NOT_DONE} or "personal_texts_in_bell")` : NOT_DONE);
/** Status changes that may hold the words of whoever ended the quote. */
const DECLINE = `h."cause" = 'quote_trigger' and h."cause_trigger" in (${marks(TYPED_REASON_TRIGGERS.length)})
  and h."reason" is not null and h."cause_quote_request_id" is not null`;

/**
 * What an erasure asks of other modules. `null`: the owner cannot be reached now, and its part is
 * left for a later run. The daily pass reaches the owners that are switched off too (issue #3915).
 */
export interface OpportunityTextErasurePorts {
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'findById' | 'listFullyAnonymizedOrganizations'>;
  readonly organizations: Pick<OrganizationDetailsPort, 'findByIds'>;
  /** Asked on the Command's own transaction, the Organization's row held. */
  readonly personalOrganizations: PersonalOrganizationCheckPort<EntityManager>;
  readonly orders: Pick<OrderReadPort, 'findByIds'>;
  readonly languages: Pick<LanguageReadPort, 'getDefault'>;
  readonly i18n: Pick<AdminI18nTranslatePort, 'translate'>;
  readonly quoteRequests: Pick<QuoteRequestReadPort, 'findByIds'> | null;
  readonly bell: AdminNotificationErasurePort<EntityManager> | null;
}

export interface OpportunityTextErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly auditRedaction: Pick<AuditRedactionPort, 'redact'>;
  readonly erasures: { readonly personalTexts: ErasureGrant; readonly declineReasons: ErasureGrant };
  /** The ordinary ports, for the event. A pass brings its own. */
  readonly ports: () => OpportunityTextErasurePorts;
}

interface AccountPage {
  readonly after: string | null;
  readonly limit: number;
}
/** A page of ids that are found in another order than their own. */
const pageOf = (ids: ReadonlySet<string>, { after, limit }: AccountPage): string[] =>
  [...ids].filter((id) => after === null || id > after).sort().slice(0, limit);

interface DeclineRow {
  readonly id: string;
  readonly quote_id: string;
  readonly reason: string;
}

/**
 * Removes texts from Opportunities after an anonymisation (issue #3914). Two rules:
 *
 * - **the customer's own words** — the reason they gave when declining a quote — go from every
 *   Opportunity that copied them (`commands/erase-decline-reasons.command.ts`);
 * - **what administrators wrote about a person** goes from the Opportunities of a personal
 *   Organization whose accounts are all anonymised
 *   (`commands/erase-personal-opportunity-texts.command.ts`). A deleted account that is not
 *   anonymised yet can still be restored, so it keeps them.
 *
 * Run by `customer_account.anonymized.v1` ({@link eraseForAccount}) and by two erasure passes
 * (`ctx.erasurePass`, issue #3915), one a rule, which find what the event did not reach: accounts
 * anonymised before this existed or while this module, Quote Requests or the bell was off, and runs
 * that failed. The platform runs them while this module is off.
 */
export class OpportunityTextErasureService {
  constructor(private readonly deps: OpportunityTextErasureServiceDeps) {}

  /** The subscriber's body, in the system scope: there is no request behind it. */
  eraseForAccount({ customerAccountId }: { readonly customerAccountId: string }): Promise<void> {
    return withSystemScope(OPPORTUNITY_TEXT_ERASURE_REASON, async () => {
      const ports = this.deps.ports();
      const account = await ports.customerAccounts.findById(customerAccountId);
      if (!account?.anonymizedAt) return;
      await this.erasePersonalTexts(customerAccountId, ports);
      await this.eraseDeclines(customerAccountId, ports, account.organizationId);
    });
  }

  /** True on most days: an Opportunity of a company or of a live customer is never marked as done. */
  async hasPersonalTexts(): Promise<boolean> {
    const [row] = await this.#query<{ any: boolean }>(
      `select exists (select 1 from "crm_opportunities" where ${stillDue(true)}) as "any"`,
      [],
    );
    return row?.any === true;
  }

  async hasDeclines(): Promise<boolean> {
    const [row] = await this.#query<{ any: boolean }>(
      `select exists (select 1 from "crm_opportunity_status_history" h where ${DECLINE}) as "any"`,
      [...TYPED_REASON_TRIGGERS],
    );
    return row?.any === true;
  }

  /**
   * One account for each personal Organization that is due. An Opportunity names its Organization
   * and no account, so `customer_accounts` says whose it is, and that all its accounts are
   * anonymised.
   */
  async accountsWithPersonalTexts(
    page: AccountPage,
    ports: Pick<OpportunityTextErasurePorts, 'organizations' | 'customerAccounts' | 'bell'>,
  ): Promise<readonly string[]> {
    const due = new Set<string>();
    let after = FIRST_ID;
    for (;;) {
      const ids = (
        await this.#query<{ id: string }>(
          `select distinct "organization_id" as "id" from "crm_opportunities"
           where "organization_id" > ? and ${stillDue(ports.bell !== null)} order by "organization_id" limit ${TEXT_ERASURE_PAGE}`,
          [after],
        )
      ).map((row) => row.id);
      if (ids.length === 0) break;
      after = ids[ids.length - 1]!;
      // Read a page at a time: every Opportunity of a company or of a live customer is among them, every day.
      const personal = (await ports.organizations.findByIds(ids)).filter((organization) => organization.isPersonal);
      if (personal.length > 0) {
        const anonymized = await ports.customerAccounts.listFullyAnonymizedOrganizations(personal.map((organization) => organization.id));
        for (const { customerAccountId } of anonymized) due.add(customerAccountId);
      }
      if (ids.length < TEXT_ERASURE_PAGE) break;
    }
    return pageOf(due, page);
  }

  /** Whoever gave a reason that is still here. Who that was is on the quote. */
  async accountsWithDeclines(page: AccountPage, ports: OpportunityTextErasurePorts): Promise<readonly string[]> {
    const authors = new Set<string>();
    for await (const decline of this.#declines(ports)) authors.add(decline.author);
    return pageOf(authors, page);
  }

  /** What administrators wrote about the person, when the account's Organization is that person's alone. */
  async erasePersonalTexts(customerAccountId: string, ports: OpportunityTextErasurePorts): Promise<void> {
    const account = await ports.customerAccounts.findById(customerAccountId);
    if (account === null) return;
    const [organization] = await ports.organizations.findByIds([account.organizationId]);
    if (organization?.isPersonal) await this.#eraseOrganization(organization.id, ports);
  }

  /** The reasons one anonymised account gave; with `organizationId`, on that Organization's Opportunities only. */
  async eraseDeclines(customerAccountId: string, ports: OpportunityTextErasurePorts, organizationId?: string): Promise<void> {
    const statusHistoryIds: string[] = [];
    for await (const decline of this.#declines(ports, organizationId)) {
      if (decline.author === customerAccountId) statusHistoryIds.push(decline.id);
    }
    for (let start = 0; start < statusHistoryIds.length; start += TEXT_ERASURE_PAGE) {
      await this.deps.commandBus.run(
        makeEraseDeclineReasonsCommand({
          customerAccountId,
          statusHistoryIds: statusHistoryIds.slice(start, start + TEXT_ERASURE_PAGE),
          erasure: this.deps.erasures.declineReasons,
        }),
      );
    }
  }

  async #eraseOrganization(organizationId: string, ports: OpportunityTextErasurePorts): Promise<void> {
    const { eventName, triggerSentences } = await this.#words(ports);
    const { bell } = ports;
    let after = FIRST_ID;
    for (;;) {
      // Out of reach, its entries keep the names: the Opportunities with an Event are marked, and only the bell is done later.
      const rows = await this.#query<{ id: string; not_done: boolean }>(
        `select "id", ${NOT_DONE} as "not_done" from "crm_opportunities"
          where "organization_id" = ? and "id" > ? and ${stillDue(bell !== null)}
          order by "id" limit ${PERSONAL_TEXT_ERASURE_BATCH}`,
        [organizationId, after],
      );
      const page = rows.map((row) => row.id);
      if (page.length === 0) return;
      after = page[page.length - 1]!;
      const [anonymized] = await ports.customerAccounts.listFullyAnonymizedOrganizations([organizationId]);
      if (anonymized === undefined) return;
      const notDone = rows.filter((row) => row.not_done).map((row) => row.id);
      const { documentNumbers, unfinishedIds } = await this.#documentNumbers(notDone, ports);
      // Entries say names and counts since issue #470; one written before may quote a text (issue #844's rule).
      // First, so a run that stops in between does both again.
      if (notDone.length > 0) await this.deps.auditRedaction.redact({
        reason: 'anonymization',
        subject: { objectType: 'customer_account', objectId: anonymized.customerAccountId },
        targets: [{ objectType: 'crm_opportunity', objectIds: notDone, keepKeys: CRM_AUDIT_REDACTION_KEEP_KEYS }],
      });
      const erased = await this.deps.commandBus.run(
        makeErasePersonalOpportunityTextsCommand({
          organizationId,
          opportunityIds: page,
          documentNumbers,
          unfinishedIds,
          eraseReminderNames: bell === null
            ? null
            : (em, opportunity) => eraseReminderNameWithin(bell, em, anonymized.customerAccountId, opportunity),
          eventName,
          triggerSentences,
          isPersonal: (em) => ports.personalOrganizations.isPersonalWithin(em, organizationId),
          erasure: this.deps.erasures.personalTexts,
        }),
      );
      if (erased === null) return;
      if (page.length < PERSONAL_TEXT_ERASURE_BATCH) return;
    }
  }

  /**
   * The numbers of the documents linked to each Opportunity. A Quote Request's number is its
   * module's to say: with that module out of reach, an Opportunity whose number is not on its pairing either
   * is `unfinished`, and a later pass takes its title up.
   */
  async #documentNumbers(
    opportunityIds: readonly string[],
    ports: OpportunityTextErasurePorts,
  ): Promise<{ documentNumbers: Map<string, string[]>; unfinishedIds: string[] }> {
    if (opportunityIds.length === 0) return { documentNumbers: new Map(), unfinishedIds: [] };
    const ids = marks(opportunityIds.length);
    const links = await this.#query<{ opportunity_id: string; kind: string; document_id: string; number: string | null }>(
      `select l."opportunity_id", l."document_kind" as "kind", l."document_id", p."quote_business_id" as "number"
         from "crm_opportunity_links" l
         left join "crm_quote_opportunities" p on l."document_kind" = 'quote_request' and p."quote_request_id" = l."document_id"
        where l."opportunity_id" in (${ids})
       union
       select "opportunity_id", 'quote_request', "quote_request_id", "quote_business_id"
         from "crm_quote_opportunities" where "opportunity_id" in (${ids})`,
      [...opportunityIds, ...opportunityIds],
    );
    const numbers = new Map<string, string>();
    for (const link of links) if (link.number !== null) numbers.set(link.document_id, link.number);
    const missing = (kind: string): string[] => [
      ...new Set(links.filter((link) => link.kind === kind && !numbers.has(link.document_id)).map((link) => link.document_id)),
    ];
    const orders = missing('order');
    if (orders.length > 0) for (const order of await ports.orders.findByIds(orders)) numbers.set(order.id, order.businessId);
    const quotes = missing('quote_request');
    if (quotes.length > 0 && ports.quoteRequests !== null) {
      for (const quote of await ports.quoteRequests.findByIds(quotes)) numbers.set(quote.id, quote.businessId);
    }
    const documentNumbers = new Map<string, string[]>();
    const unfinished = new Set<string>();
    for (const link of links) {
      const number = numbers.get(link.document_id);
      if (number !== undefined) documentNumbers.set(link.opportunity_id, [...(documentNumbers.get(link.opportunity_id) ?? []), number]);
      else if (link.kind === 'quote_request' && ports.quoteRequests === null) unfinished.add(link.opportunity_id);
    }
    return { documentNumbers, unfinishedIds: [...unfinished] };
  }

  /** What a nameless Event is called, and the sentences a quote trigger writes itself. */
  async #words({ languages, i18n }: Pick<OpportunityTextErasurePorts, 'languages' | 'i18n'>): Promise<{ eventName: string; triggerSentences: Set<string> }> {
    const language = (await languages.getDefault())?.code ?? null;
    const translate: QuoteTriggerTranslate = (moduleId, key, inLanguage) => i18n.translate(moduleId, key, inLanguage);
    const triggerSentences = new Set(
      [QUOTE_TRIGGER_SENTENCES.en, QUOTE_TRIGGER_SENTENCES.pl].flatMap((sentences) => Object.values(sentences)),
    );
    if (language === null) return { eventName: 'Event', triggerSentences };
    for (const trigger of TYPED_REASON_TRIGGERS) {
      const sentence = await quoteTriggerSentenceIn(trigger, language, translate);
      if (sentence !== null) triggerSentences.add(sentence);
    }
    const key = 'history.field.eventName';
    const word = (await translate('crm', key, language)).trim();
    return { eventName: word === '' || word.endsWith(key) ? 'Event' : word, triggerSentences };
  }

  /** The typed reasons still here and who gave each. Who declined is on the quote: none when it cannot be asked. */
  async *#declines(
    ports: OpportunityTextErasurePorts,
    organizationId?: string,
  ): AsyncGenerator<{ readonly id: string; readonly author: string }> {
    if (ports.quoteRequests === null) return;
    const { triggerSentences } = await this.#words(ports);
    let after = FIRST_ID;
    for (;;) {
      const page = await this.#query<DeclineRow>(
        `select h."id", h."cause_quote_request_id" as "quote_id", h."reason" from "crm_opportunity_status_history" h
           ${organizationId ? `join "crm_opportunities" o on o."id" = h."opportunity_id" and o."organization_id" = ?` : ''}
          where ${DECLINE} and h."id" > ? order by h."id" limit ${TEXT_ERASURE_PAGE}`,
        [...(organizationId ? [organizationId] : []), ...TYPED_REASON_TRIGGERS, after],
      );
      if (page.length === 0) return;
      after = page[page.length - 1]!.id;
      const rows = page.filter((row) => !triggerSentences.has(row.reason));
      const quotes = rows.length === 0 ? [] : await ports.quoteRequests.findByIds([...new Set(rows.map((row) => row.quote_id))]);
      const authorOf = new Map(quotes.map((quote) => [quote.id, quote.canceledByCustomerAccountId ?? null]));
      for (const row of rows) {
        const author = authorOf.get(row.quote_id);
        if (author) yield { id: row.id, author };
      }
      if (page.length < TEXT_ERASURE_PAGE) return;
    }
  }

  #query<T extends object>(sql: string, params: readonly unknown[]): Promise<T[]> {
    return this.deps.emFactory().getConnection().execute<T[]>(sql, [...params]);
  }
}
