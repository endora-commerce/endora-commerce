import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CustomerAccountReadPort,
  OrderReadPort,
  OrganizationDetailsPort,
  TranslationLanguage,
} from '@endora-commerce/contracts';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled, type AuditRedactionPort } from '@endora-commerce/platform/kernel';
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
import type { CrmReminderNames } from './crm-notifier.js';
import type { CrmQuoteRequests } from './crm-quote-requests.js';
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

export interface OpportunityTextErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'findByIds' | 'listFullyAnonymizedOrganizations'>;
  readonly organizations: Pick<OrganizationDetailsPort, 'findByIds'>;
  /** The Organization on the Command's own transaction, its row held. */
  readonly organizationRows: Pick<PersonalOrganizationProvisionApi, 'organizationWithin'>;
  readonly orders: Pick<OrderReadPort, 'findByIds'>;
  readonly reminderNames: CrmReminderNames;
  readonly quoteRequests: Pick<CrmQuoteRequests, 'isPresent' | 'findRecords'>;
  readonly auditRedaction: Pick<AuditRedactionPort, 'redact'>;
  readonly defaultLanguage: () => Promise<TranslationLanguage | null>;
  readonly translate: QuoteTriggerTranslate;
  readonly erasures: { readonly personalTexts: ErasureGrant; readonly declineReasons: ErasureGrant };
  readonly log: { warn(fields: Record<string, unknown>, message: string): void };
}

interface DeclineRow {
  readonly id: string;
  readonly quote_id: string;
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
 * Run by `customer_account.anonymized.v1` ({@link eraseForAccount}) and by the daily pass
 * ({@link reconcile}), which finds what the event did not reach: accounts anonymised before this
 * existed or while the module, or Quote Requests, was off, and runs that failed.
 */
export class OpportunityTextErasureService {
  constructor(private readonly deps: OpportunityTextErasureServiceDeps) {}

  /** The subscriber's body, in the system scope: there is no request behind it. */
  eraseForAccount(account: { readonly customerAccountId: string; readonly organizationId: string }): Promise<void> {
    return withSystemScope(OPPORTUNITY_TEXT_ERASURE_REASON, async () => {
      const [organization] = await this.deps.organizations.findByIds([account.organizationId]);
      if (organization?.isPersonal) await this.#eraseOrganization(organization.id);
      await this.#eraseDeclines({ customerAccountId: account.customerAccountId, organizationId: account.organizationId });
    });
  }

  /**
   * Whether there is anything to ask about — one boolean, asked outside any scope. True on most
   * days: an Opportunity of a company or of a live customer is never marked as done.
   */
  async hasWork(): Promise<boolean> {
    const [row] = await this.#query<{ any: boolean }>(
      `select (exists (select 1 from "crm_opportunities" where ${stillDue(this.deps.reminderNames.isPresent())})
         or exists (select 1 from "crm_opportunity_status_history" h where ${DECLINE})) as "any"`,
      [...TYPED_REASON_TRIGGERS],
    );
    return row?.any === true;
  }

  /**
   * One pass, inside the scope the tick entered. An Organization or an account that fails is logged
   * and left for the next pass; the others are done.
   */
  async reconcile(): Promise<void> {
    let after = FIRST_ID;
    for (;;) {
      const page = (
        await this.#query<{ id: string }>(
          `select distinct "organization_id" as "id" from "crm_opportunities"
           where "organization_id" > ? and ${stillDue(this.deps.reminderNames.isPresent())} order by "organization_id" limit ${TEXT_ERASURE_PAGE}`,
          [after],
        )
      ).map((row) => row.id);
      if (page.length === 0) break;
      after = page[page.length - 1]!;
      // Read a page at a time: every Opportunity of a company or of a live customer is among them, every day.
      const personal = (await this.deps.organizations.findByIds(page)).filter((organization) => organization.isPersonal);
      const due = await this.deps.customerAccounts.listFullyAnonymizedOrganizations(personal.map((organization) => organization.id));
      for (const { organizationId } of due) {
        await this.#attempt({ organizationId }, () => this.#eraseOrganization(organizationId));
      }
      if (page.length < TEXT_ERASURE_PAGE) break;
    }
    await this.#eraseDeclines();
  }

  async #attempt(about: Record<string, unknown>, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      rethrowIfModuleDisabled(error);
      this.deps.log.warn(
        { ...about, error: error instanceof Error ? error.message : String(error) },
        'crm: removing the texts of an anonymised customer failed; the next pass retries',
      );
    }
  }

  async #eraseOrganization(organizationId: string): Promise<void> {
    const { eventName, triggerSentences } = await this.#words();
    let after = FIRST_ID;
    for (;;) {
      // Off, its entries keep the names: the Opportunities with an Event are marked, and only the bell is done later.
      const bellPresent = this.deps.reminderNames.isPresent();
      const rows = await this.#query<{ id: string; not_done: boolean }>(
        `select "id", ${NOT_DONE} as "not_done" from "crm_opportunities"
          where "organization_id" = ? and "id" > ? and ${stillDue(bellPresent)}
          order by "id" limit ${PERSONAL_TEXT_ERASURE_BATCH}`,
        [organizationId, after],
      );
      const page = rows.map((row) => row.id);
      if (page.length === 0) return;
      after = page[page.length - 1]!;
      const [anonymized] = await this.deps.customerAccounts.listFullyAnonymizedOrganizations([organizationId]);
      if (anonymized === undefined) return;
      const notDone = rows.filter((row) => row.not_done).map((row) => row.id);
      const { documentNumbers, unfinishedIds } = await this.#documentNumbers(notDone);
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
          eraseReminderNames: bellPresent ? this.deps.reminderNames.eraseWithin : null,
          eventName,
          triggerSentences,
          isPersonal: async (em) =>
            (await this.deps.organizationRows.organizationWithin(em, organizationId, 'for_share'))?.isPersonal === true,
          erasure: this.deps.erasures.personalTexts,
        }),
      );
      if (erased === null) return;
      if (page.length < PERSONAL_TEXT_ERASURE_BATCH) return;
    }
  }

  /**
   * The numbers of the documents linked to each Opportunity. A Quote Request's number is its
   * module's to say: with that module off, an Opportunity whose number is not on its pairing either
   * is `unfinished`, and a later pass takes its title up.
   */
  async #documentNumbers(
    opportunityIds: readonly string[],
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
    if (orders.length > 0) for (const order of await this.deps.orders.findByIds(orders)) numbers.set(order.id, order.businessId);
    const quotes = missing('quote_request');
    const quotesReadable = this.deps.quoteRequests.isPresent();
    if (quotes.length > 0 && quotesReadable) {
      for (const quote of await this.deps.quoteRequests.findRecords(quotes)) numbers.set(quote.id, quote.businessId);
    }
    const documentNumbers = new Map<string, string[]>();
    const unfinished = new Set<string>();
    for (const link of links) {
      const number = numbers.get(link.document_id);
      if (number !== undefined) documentNumbers.set(link.opportunity_id, [...(documentNumbers.get(link.opportunity_id) ?? []), number]);
      else if (link.kind === 'quote_request' && !quotesReadable) unfinished.add(link.opportunity_id);
    }
    return { documentNumbers, unfinishedIds: [...unfinished] };
  }

  /** What a nameless Event is called, and the sentences a quote trigger writes itself. */
  async #words(): Promise<{ eventName: string; triggerSentences: Set<string> }> {
    const language = await this.deps.defaultLanguage();
    const triggerSentences = new Set(
      [QUOTE_TRIGGER_SENTENCES.en, QUOTE_TRIGGER_SENTENCES.pl].flatMap((sentences) => Object.values(sentences)),
    );
    if (language === null) return { eventName: 'Event', triggerSentences };
    for (const trigger of TYPED_REASON_TRIGGERS) {
      const sentence = await quoteTriggerSentenceIn(trigger, language, this.deps.translate);
      if (sentence !== null) triggerSentences.add(sentence);
    }
    const key = 'history.field.eventName';
    const word = (await this.deps.translate('crm', key, language)).trim();
    return { eventName: word === '' || word.endsWith(key) ? 'Event' : word, triggerSentences };
  }

  /**
   * The declines, of one account or of every anonymised one. Who declined is on the quote, so with
   * Quote Requests off nothing is asked and a later pass does it.
   */
  async #eraseDeclines(only?: { readonly customerAccountId: string; readonly organizationId: string }): Promise<void> {
    if (!this.deps.quoteRequests.isPresent()) return;
    const { triggerSentences } = await this.#words();
    let after = FIRST_ID;
    for (;;) {
      const page = await this.#query<DeclineRow & { reason: string }>(
        `select h."id", h."cause_quote_request_id" as "quote_id", h."reason" from "crm_opportunity_status_history" h
           ${only ? `join "crm_opportunities" o on o."id" = h."opportunity_id" and o."organization_id" = ?` : ''}
          where ${DECLINE} and h."id" > ? order by h."id" limit ${TEXT_ERASURE_PAGE}`,
        [...(only ? [only.organizationId] : []), ...TYPED_REASON_TRIGGERS, after],
      );
      if (page.length === 0) return;
      after = page[page.length - 1]!.id;
      const rows = page.filter((row) => !triggerSentences.has(row.reason));
      const quotes = rows.length === 0 ? [] : await this.deps.quoteRequests.findRecords([...new Set(rows.map((row) => row.quote_id))]);
      const authorOf = new Map(quotes.map((quote) => [quote.id, quote.canceledByCustomerAccountId ?? null]));
      const authors = [...new Set(authorOf.values())].filter(
        (id): id is string => id !== null && (only === undefined || id === only.customerAccountId),
      );
      const accounts = authors.length === 0 ? [] : await this.deps.customerAccounts.findByIds(authors);
      for (const { id: customerAccountId, anonymizedAt } of accounts) {
        if (anonymizedAt == null) continue;
        const erase = async (): Promise<void> => {
          await this.deps.commandBus.run(
            makeEraseDeclineReasonsCommand({
              customerAccountId,
              statusHistoryIds: rows.filter((row) => authorOf.get(row.quote_id) === customerAccountId).map((row) => row.id),
              erasure: this.deps.erasures.declineReasons,
            }),
          );
        };
        if (only) await erase();
        else await this.#attempt({ customerAccountId }, erase);
      }
      if (page.length < TEXT_ERASURE_PAGE) return;
    }
  }

  #query<T extends object>(sql: string, params: readonly unknown[]): Promise<T[]> {
    return this.deps.emFactory().getConnection().execute<T[]>(sql, [...params]);
  }
}
