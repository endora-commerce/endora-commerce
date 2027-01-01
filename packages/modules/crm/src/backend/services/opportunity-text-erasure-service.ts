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
import type { AuditRedactionPort, ErasurePassAccounts } from '@endora-commerce/platform/kernel';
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
import { CrmOpportunityStatusHistory } from '../entities/crm-opportunity-status-history.entity.js';
import { eraseReminderNameWithin } from './crm-notifier.js';
import { CRM_AUDIT_REDACTION_KEEP_KEYS } from './opportunity-audit-state.js';

/** Opportunities taken per transaction. */
export const PERSONAL_TEXT_ERASURE_BATCH = 100;
/** Status changes read, or emptied, at once. */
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
 * What an erasure asks of other modules, reached also while they are switched off (issue #3915).
 * `null`: the owner is not installed, and its part is left for a later run.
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
}

interface AccountPage {
  readonly after: string | null;
  readonly limit: number;
}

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
 * Two erasure passes (`ctx.erasurePass`, issue #3915), one a rule. `customer_account.anonymized.v1`
 * runs them for its account; the daily run finds what the event did not reach: accounts anonymised
 * before this existed or while this module was off, and runs that failed. The platform runs them
 * while this module is off.
 */
export class OpportunityTextErasureService {
  constructor(private readonly deps: OpportunityTextErasureServiceDeps) {}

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
      `select exists (select 1 from "crm_opportunity_status_history" h
         where ${DECLINE} and (not h."reason_author_checked" or h."reason_author_account_id" is not null)) as "any"`,
      [...TYPED_REASON_TRIGGERS],
    );
    return row?.any === true;
  }

  /**
   * One account for each personal Organization that is due, paged by Organization. An Opportunity
   * names its Organization and no account, so `customer_accounts` says whose it is, and that all its
   * accounts are anonymised.
   */
  async accountsWithPersonalTexts(
    { after, limit }: AccountPage,
    ports: Pick<OpportunityTextErasurePorts, 'organizations' | 'customerAccounts' | 'bell'>,
  ): Promise<ErasurePassAccounts> {
    const ids = (
      await this.#query<{ id: string }>(
        `select distinct "organization_id" as "id" from "crm_opportunities"
         where "organization_id" > ? and ${stillDue(ports.bell !== null)} order by "organization_id" limit ?`,
        [after ?? FIRST_ID, limit],
      )
    ).map((row) => row.id);
    const personal = ids.length === 0 ? [] : (await ports.organizations.findByIds(ids)).filter((organization) => organization.isPersonal);
    const anonymized =
      personal.length === 0 ? [] : await ports.customerAccounts.listFullyAnonymizedOrganizations(personal.map((organization) => organization.id));
    return {
      accounts: anonymized.map(({ customerAccountId }) => customerAccountId),
      next: ids.length < limit ? null : ids[ids.length - 1]!,
    };
  }

  /** The next page of customers whose own reason is still here. */
  async accountsWithDeclines({ after, limit }: AccountPage, ports: OpportunityTextErasurePorts): Promise<readonly string[]> {
    if (after === null) await this.#findAuthors(ports);
    const rows = await this.#query<{ id: string }>(
      `select distinct h."reason_author_account_id" as "id" from "crm_opportunity_status_history" h
        where ${DECLINE} and h."reason_author_account_id" > ? order by 1 limit ?`,
      [...TYPED_REASON_TRIGGERS, after ?? FIRST_ID, limit],
    );
    return rows.map((row) => row.id);
  }

  /** What administrators wrote about the person, when the account's Organization is that person's alone. */
  async erasePersonalTexts(customerAccountId: string, ports: OpportunityTextErasurePorts): Promise<void> {
    const account = await ports.customerAccounts.findById(customerAccountId);
    if (account === null) return;
    const [organization] = await ports.organizations.findByIds([account.organizationId]);
    if (organization?.isPersonal) await this.#eraseOrganization(organization.id, ports);
  }

  /** The reasons one anonymised account gave. */
  async eraseDeclines(customerAccountId: string, ports: OpportunityTextErasurePorts): Promise<void> {
    await this.#findAuthors(ports);
    let after = FIRST_ID;
    for (;;) {
      const rows = await this.#query<{ id: string }>(
        `select h."id" from "crm_opportunity_status_history" h
          where ${DECLINE} and h."reason_author_account_id" = ? and h."id" > ? order by h."id" limit ${TEXT_ERASURE_PAGE}`,
        [...TYPED_REASON_TRIGGERS, customerAccountId, after],
      );
      if (rows.length === 0) return;
      after = rows[rows.length - 1]!.id;
      await this.deps.commandBus.run(
        makeEraseDeclineReasonsCommand({
          customerAccountId,
          statusHistoryIds: rows.map((row) => row.id),
          erasure: this.deps.erasures.declineReasons,
        }),
      );
      if (rows.length < TEXT_ERASURE_PAGE) return;
    }
  }

  async #eraseOrganization(organizationId: string, ports: OpportunityTextErasurePorts): Promise<void> {
    const { eventName, triggerSentences } = await this.#words(ports);
    const { bell } = ports;
    let after = FIRST_ID;
    for (;;) {
      // Not installed, its entries keep the names: the Opportunities with an Event are marked, and only the bell is done later.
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
            : (em, opportunity) => eraseReminderNameWithin(bell, em, opportunity),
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
   * module's to say: with that module not installed, an Opportunity whose number is not on its pairing either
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

  /**
   * Notes who gave each reason not asked about yet; a sentence the trigger wrote itself has no author.
   * Who declined is on the quote, so each is asked once, and a day without a decline asks nothing.
   * A quote that is not answered says nothing about its author: its reason is asked about again by the next
   * run. It stays as long as the quote does not come back, since nobody can say then whose words it is;
   * nothing in the product deletes a quote that was declined.
   */
  async #findAuthors(ports: OpportunityTextErasurePorts): Promise<void> {
    const { quoteRequests } = ports;
    if (quoteRequests === null) return;
    let sentences: ReadonlySet<string> | null = null;
    let after = FIRST_ID;
    for (;;) {
      const page = await this.#query<DeclineRow>(
        `select h."id", h."cause_quote_request_id" as "quote_id", h."reason" from "crm_opportunity_status_history" h
          where ${DECLINE} and not h."reason_author_checked" and h."id" > ? order by h."id" limit ${TEXT_ERASURE_PAGE}`,
        [...TYPED_REASON_TRIGGERS, after],
      );
      if (page.length === 0) return;
      after = page[page.length - 1]!.id;
      sentences ??= (await this.#words(ports)).triggerSentences;
      const typed = page.filter((row) => !sentences!.has(row.reason));
      const quotes = typed.length === 0 ? [] : await quoteRequests.findByIds([...new Set(typed.map((row) => row.quote_id))]);
      const canceledBy = new Map(quotes.map((quote): [string, string | null] => [quote.id, quote.canceledByCustomerAccountId ?? null]));
      const byAuthor = new Map<string | null, string[]>();
      for (const row of page) {
        const author = sentences.has(row.reason) ? null : canceledBy.get(row.quote_id);
        if (author === undefined) continue;
        byAuthor.set(author, [...(byAuthor.get(author) ?? []), row.id]);
      }
      const em = this.deps.emFactory();
      for (const [reasonAuthorAccountId, ids] of byAuthor) {
        // command-coverage-ignore: the erasure's own note of what the quote says; nobody's change, and the erasure is audited.
        await em.nativeUpdate(CrmOpportunityStatusHistory, { id: { $in: ids } }, { reasonAuthorAccountId, reasonAuthorChecked: true });
      }
      if (page.length < TEXT_ERASURE_PAGE) return;
    }
  }

  #query<T extends object>(sql: string, params: readonly unknown[]): Promise<T[]> {
    return this.deps.emFactory().getConnection().execute<T[]>(sql, [...params]);
  }
}
