import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { isQuoteLedMode } from '../domain/quote-led-mode.js';
import { CrmQuoteTriggerMapping } from '../entities/crm-quote-trigger-mapping.entity.js';
import { getTenantContext } from '@endora-commerce/platform/tenancy';

/** The acts quote-led mode refuses an operator (`specs/209-quote-led-crm/` research R-10). */
export type QuoteLedManagedToken =
  | 'create'
  | 'link'
  | 'owner'
  | 'value'
  | 'managed_field'
  | 'closing_stage'
  | 'shared_stage'
  | 'delete';

const SENTENCES: Readonly<Record<QuoteLedManagedToken, string>> = {
  create: 'Opportunities follow quotes in this installation. Create a quote instead.',
  link: 'Opportunities follow quotes in this installation. Create a quote instead.',
  owner: "The owner follows the quote's assigned operator.",
  value: 'The value is calculated from the quote and its order.',
  managed_field: 'This is set from the quote.',
  closing_stage: "The quote's progress sets this stage.",
  shared_stage: 'This stage is set automatically when the quote is shared or first answered.',
  delete: 'This opportunity belongs to a quote and is removed only with the mode off.',
};

/** 409 `CRM_QUOTE_LED_MANAGED`, the act as the refusal token (contracts/admin-api.md §4). */
export function quoteLedManaged(token: QuoteLedManagedToken, opportunityId?: string): HttpError {
  return new HttpError(409, ERROR_CODES.CRM_QUOTE_LED_MANAGED, SENTENCES[token], {
    code: token,
    ...(opportunityId ? { opportunityId } : {}),
  });
}

/**
 * Whether quote-led mode is on and whether an Opportunity is a quote's (`specs/209-quote-led-crm/`
 * research R-10). The refusals live in the services' operator methods, so the admin routes and
 * `opportunityCommandPort` meet the same check; the system paths (creation for a document, the
 * order joining its quote's Opportunity, trigger and order-status moves) are other methods and are
 * never refused. Each check is asked inside the write's Command, before its first write: the
 * pairing row is read there `for share`, so a pairing created meanwhile is seen.
 */
export class QuoteLedGuard {
  constructor(
    private readonly settings: Pick<SettingsReadPort, 'get'>,
    /** Whether `quote_requests` is effectively present — a quote page to lead to; absent reads as present. */
    private readonly quoteRequestsPresent: () => boolean = () => true,
  ) {}

  modeOn(): Promise<boolean> {
    return isQuoteLedMode(this.settings);
  }

  /** The Opportunity was created for a quote (a pair in state `created`), read under `em`'s transaction. */
  async isQuoteOpportunity(em: EntityManager, opportunityId: string): Promise<boolean> {
    const rows = await em.execute<Array<{ id: string }>>(
      `select "id" from "crm_quote_opportunities" where "opportunity_id" = ? and "state" = 'created' for share`,
      [opportunityId],
    );
    return rows.length > 0;
  }

  /**
   * `specs/209-quote-led-crm/` research R-13 — the quote each of `opportunityIds` belongs to, for
   * the ones that are an **active quote's Opportunity**: the mode is on, `quote_requests` is
   * present and the pair is `created`. Empty otherwise, so every caller renders as today (FR-003).
   * One statement for the batch; the quote's number is the one the pair recorded.
   *
   * Read from this module's own table, so it says nothing of who may see the quote: what is shown
   * to somebody goes through {@link QuoteLedQuotes}.
   */
  async activeQuotesOf(
    em: EntityManager,
    opportunityIds: readonly string[],
  ): Promise<Map<string, { id: string; businessId: string }>> {
    if (opportunityIds.length === 0 || !this.quoteRequestsPresent() || !(await this.modeOn())) return new Map();
    const rows = await em.execute<Array<{ opportunity_id: string; quote_request_id: string; quote_business_id: string }>>(
      `select "opportunity_id", "quote_request_id", "quote_business_id" from "crm_quote_opportunities"
        where "state" = 'created' and "opportunity_id" = any(?::uuid[])`,
      [`{${[...new Set(opportunityIds)].join(',')}}`],
    );
    return new Map(rows.map((row) => [row.opportunity_id, { id: row.quote_request_id, businessId: row.quote_business_id }]));
  }

  /** Refuses `token` while the mode is on — for any Opportunity (`create`, `link`). */
  async refuseInMode(token: 'create' | 'link', opportunityId?: string): Promise<void> {
    if (await this.modeOn()) throw quoteLedManaged(token, opportunityId);
  }

  /**
   * Refuses an operator's move of a quote's Opportunity to a stage the quote sets: into or out of
   * a closing stage, or into the one the `shared` trigger is mapped to — a card moved there by
   * hand would say the customer has a quote nobody shared.
   */
  async refuseStageMove(em: EntityManager, opportunityId: string, move: { to: string; closing: boolean }): Promise<void> {
    if (move.closing) return this.refuseForQuote(em, opportunityId, 'closing_stage');
    if (!(await this.modeOn())) return;
    const shared = await em.count(CrmQuoteTriggerMapping, { triggerCode: 'shared', opportunityStatusCode: move.to });
    if (shared > 0) await this.refuseForQuote(em, opportunityId, 'shared_stage');
  }

  /** Refuses `token` while the mode is on and the Opportunity is a quote's. */
  async refuseForQuote(em: EntityManager, opportunityId: string, token: QuoteLedManagedToken): Promise<void> {
    if ((await this.modeOn()) && (await this.isQuoteOpportunity(em, opportunityId))) {
      throw quoteLedManaged(token, opportunityId);
    }
  }
}

export interface QuoteLedQuotesDeps {
  guard: Pick<QuoteLedGuard, 'activeQuotesOf'>;
  /** Whether `quote_requests.visibility` hides quotes at all (`specs/222-quote-request-visibility/` FR-014). */
  quotesNarrowed: () => Promise<boolean>;
  /** Whether an administrator may open quotes (`rfqs:read` or `rfqs:handle`) — a quote's id is kept only for one who may. */
  mayOpenQuotes: (adminUserId: string) => Promise<boolean>;
  /**
   * Which of these quotes the ambient caller sees, as `quote_requests` answers it
   * (`specs/222-quote-request-visibility/` FR-011).
   */
  visibleQuoteIds: (quoteRequestIds: readonly string[]) => Promise<ReadonlySet<string>>;
}

/**
 * The quotes behind Opportunities as somebody may be **shown** them. Apart from the guard, which
 * every write asks: this one reads through `quote_requests`' port, whose gate may refuse.
 */
export class QuoteLedQuotes {
  constructor(private readonly deps: QuoteLedQuotesDeps) {}

  /** `QuoteLedGuard.activeQuotesOf` without the quotes hidden from the ambient caller: such an Opportunity reads as a classic one. */
  async visibleQuotesOf(
    em: EntityManager,
    opportunityIds: readonly string[],
  ): Promise<Map<string, { id: string; businessId: string }>> {
    const quotes = await this.deps.guard.activeQuotesOf(em, opportunityIds);
    if (quotes.size === 0 || !(await this.deps.quotesNarrowed())) return quotes;
    const visible = await this.deps.visibleQuoteIds([...quotes.values()].map((quote) => quote.id));
    return new Map([...quotes].filter(([, quote]) => visible.has(quote.id)));
  }

  /**
   * `visibleQuotesOf`, as the **acting reader** may see it (Checkpoint B security review): the
   * quote's number always (A-11 — the Opportunity reads as its quote), its id only for a reader
   * who may open quotes. A reader who may not gets nothing to follow or probe with; anyone who is
   * not a signed-in administrator counts as one who may not.
   */
  async quotesForReader(
    em: EntityManager,
    opportunityIds: readonly string[],
  ): Promise<Map<string, { id?: string; businessId: string }>> {
    const quotes = await this.visibleQuotesOf(em, opportunityIds);
    if (quotes.size === 0) return quotes;
    const actor = getTenantContext()?.actor;
    const may = actor?.kind === 'admin' && Boolean(actor.id) ? await this.deps.mayOpenQuotes(actor.id as string) : false;
    if (may) return quotes;
    return new Map([...quotes].map(([opportunityId, quote]) => [opportunityId, { businessId: quote.businessId }]));
  }
}
