import type { EntityManager } from '@mikro-orm/postgresql';
import { LockMode } from '@mikro-orm/core';
import type { QuoteRequestRecord } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { assertMergeWritable } from '@endora-commerce/platform/tenancy';
import { CrmOpportunity } from '../entities/crm-opportunity.entity.js';
import { assignedEvent } from './opportunity-assignment-service.js';
import { auditSnapshot, opportunityValues, recordValueChange } from './opportunity-audit-state.js';
import { isQuoteLedSystem, type QuoteLedSystem } from './quote-led-system.js';
import { RECONCILE_DUE_AFTER_SECONDS, RECONCILE_NEVER_WHERE, RECONCILE_STALE_WHERE } from './quote-led-sweep-probe.js';

/**
 * `specs/203-quote-led-crm/` research R-07 — a quote's Opportunity follows its quote: the buyer's
 * Organization, the contact, the payer and the owner. Values come **only** from the quote's
 * record read through `quoteRequestReadPort`, never from an event payload. The owner follows the
 * quote's assigned operator when one is set and differs; a cleared assignee keeps the owner
 * (FR-017). The contact and the payer are the quote's own, already validated by
 * `quote_requests`, so CRM does not judge them again.
 *
 * One Command, `crm.opportunity.follow_quote`, audited, writes what changed — each changed field
 * named in the history entry (`changedFields`, `assignedAdminUserId`) — and stamps the pairing's
 * `organization_id` and `reconciled_at`. A pair whose quote already matches writes no audit entry
 * and is stamped only when its stamp is older than {@link RECONCILE_DUE_AFTER_SECONDS} or its
 * pairing names another Organization: an event that changed nothing writes nothing, and a pair
 * the sweep compared rests for the cadence. Only CRM calls it: it takes {@link QuoteLedSystem}.
 */
export const RECONCILE_BATCH = 200;

export type ReconcileOutcome = 'followed' | 'unchanged' | 'no_pairing' | 'quote_missing' | 'mode_off' | 'owner_absent';

export interface QuoteLedReconcileDeps {
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly emFactory: () => EntityManager;
  readonly modeOn: () => Promise<boolean>;
  /** `quote_requests`' presence, and its records as the caller may see them. */
  readonly quoteRequests: {
    isPresent(): boolean;
    findRecord(id: string): Promise<QuoteRequestRecord | null>;
    findRecords(ids: readonly string[]): Promise<QuoteRequestRecord[]>;
  };
  /** After a pair was reconciled: the project link compared too (research R-08). */
  readonly afterFollow?: (pair: { quoteRequestId: string; opportunityId: string }) => Promise<void>;
  /** The sweep only: the triggers the quote's record owes and no event applied (research R-07). */
  readonly catchUp?: (quote: QuoteRequestRecord) => Promise<void>;
  readonly log: Pick<PlatformLogger, 'error'>;
}

interface Pair {
  readonly quoteRequestId: string;
  readonly opportunityId: string;
}

/** What the Opportunity should hold, read from the quote. */
interface Followed {
  readonly organizationId: string;
  readonly customerAccountId: string | null;
  readonly payerOrganizationId: string | null;
  /** `null`: the quote has no assignee, so the owner is kept. */
  readonly ownerAdminUserId: string | null;
}

function followedOf(quote: QuoteRequestRecord): Followed {
  return {
    organizationId: quote.organizationId,
    customerAccountId: quote.customerAccountId ?? null,
    payerOrganizationId: quote.payerOrganizationId ?? null,
    ownerAdminUserId: quote.assignedAdminUserId ?? null,
  };
}

interface FollowResult {
  readonly outcome: 'followed' | 'unchanged' | 'no_pairing';
  readonly reassigned: {
    opportunityId: string;
    organizationId: string;
    assignedAdminUserId: string | null;
    previousAdminUserId: string | null;
  } | null;
}

/** The Command: the pairing and the Opportunity locked, the quote's parties and owner written. */
export function followQuoteCommand(pair: Pair, followed: Followed): Command<FollowResult> {
  return {
    action: 'crm.opportunity.follow_quote',
    objectType: 'crm_opportunity',
    objectId: pair.opportunityId,
    run: async ({ em }) => {
      // The Opportunity first, then its pairing: the order every write that holds both takes (the
      // delete that detaches the pairing, the merge's re-point, a trigger's outcome), so two of
      // them never wait on each other. A delete that won the lock leaves no Opportunity here.
      const opportunity = await em.findOne(
        CrmOpportunity,
        { id: pair.opportunityId },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      if (!opportunity) return { result: { outcome: 'no_pairing', reassigned: null }, skipAudit: true };
      // The pairing as it is now, held while the Opportunity changes.
      const rows = await em.execute<Array<{ opportunity_id: string | null; organization_id: string | null; stale: boolean }>>(
        `select "opportunity_id", "organization_id",
                ("reconciled_at" is null or "reconciled_at" < now() - interval '${RECONCILE_DUE_AFTER_SECONDS} seconds') as "stale"
           from "crm_quote_opportunities"
          where "quote_request_id" = ? and "state" = 'created' for update`,
        [pair.quoteRequestId],
      );
      const pairing = rows[0];
      if (pairing?.opportunity_id !== pair.opportunityId) {
        return { result: { outcome: 'no_pairing', reassigned: null }, skipAudit: true };
      }
      // The pairing's Organization is stamped in SQL: a merge's freeze is asked first, for the value
      // it sets and the one it replaces, read `for update` above (FR-047).
      assertMergeWritable('organization', [followed.organizationId, pairing.organization_id]);

      const stamp = () =>
        em.execute(
          `update "crm_quote_opportunities"
              set "organization_id" = ?, "reconciled_at" = now(), "updated_at" = now()
            where "quote_request_id" = ?`,
          [followed.organizationId, pair.quoteRequestId],
        );
      const before = auditSnapshot(opportunity);
      const valuesBefore = { ...opportunityValues(opportunity), payerOrganizationId: opportunity.payerOrganizationId ?? null };
      const previousAdminUserId = opportunity.assignedAdminUserId ?? null;

      opportunity.organizationId = followed.organizationId;
      opportunity.customerAccountId = followed.customerAccountId;
      opportunity.payerOrganizationId = followed.payerOrganizationId;
      // FR-017: a cleared assignee keeps the owner.
      if (followed.ownerAdminUserId !== null) opportunity.assignedAdminUserId = followed.ownerAdminUserId;
      const valuesAfter = { ...opportunityValues(opportunity), payerOrganizationId: opportunity.payerOrganizationId ?? null };
      const ownerChanged = (opportunity.assignedAdminUserId ?? null) !== previousAdminUserId;

      const values = recordValueChange(em, opportunity.id, { before: valuesBefore, after: valuesAfter });
      if (!ownerChanged && values.changedFields === undefined) {
        // Nothing to follow: stamped only when the stamp is due or the pairing's Organization drifted.
        if (pairing.stale || pairing.organization_id !== followed.organizationId) await stamp();
        return { result: { outcome: 'unchanged', reassigned: null }, skipAudit: true };
      }
      opportunity.version += 1;
      await em.flush();
      await stamp();
      return {
        result: {
          outcome: 'followed',
          reassigned: ownerChanged
            ? {
                opportunityId: opportunity.id,
                organizationId: opportunity.organizationId,
                assignedAdminUserId: opportunity.assignedAdminUserId ?? null,
                previousAdminUserId,
              }
            : null,
        },
        before,
        after: { ...auditSnapshot(opportunity), ...values },
      };
    },
    event: (result) => (result.reassigned ? assignedEvent(result.reassigned) : undefined),
  };
}

/** `crm.quote_opportunity.reconciled` — the pairs compared with nothing to follow, stamped. Bookkeeping. */
function stampReconciledCommand(quoteRequestIds: readonly string[]): Command<void> {
  return {
    action: 'crm.quote_opportunity.reconciled',
    objectType: 'crm_quote_opportunity',
    objectId: 'sweep',
    run: async ({ em }) => {
      await em.execute(
        `update "crm_quote_opportunities" set "reconciled_at" = now()
          where "state" = 'created' and "quote_request_id" = any(?::uuid[])`,
        [`{${quoteRequestIds.join(',')}}`],
      );
      return { result: undefined, skipAudit: true };
    },
  };
}

export class QuoteLedReconcileService {
  constructor(private readonly deps: QuoteLedReconcileDeps) {}

  /** One quote's Opportunity, at once (`rfq.parties_changed.v1`, `rfq.assigned.v1`, quote events). */
  async reconcile(quoteRequestId: string, system: QuoteLedSystem): Promise<ReconcileOutcome> {
    this.#assertSystem(system);
    if (!(await this.deps.modeOn())) return 'mode_off';
    if (!this.deps.quoteRequests.isPresent()) return 'owner_absent';
    const pair = await this.#pair(quoteRequestId);
    if (!pair) return 'no_pairing';
    const quote = await this.deps.quoteRequests.findRecord(quoteRequestId);
    if (!quote) return 'quote_missing';
    return this.#follow(pair, quote);
  }

  /**
   * The sweep's safety net (research R-07): up to {@link RECONCILE_BATCH} `created` pairs, least
   * recently reconciled first, read with one `findByIds`. A pair's failure is logged in full and
   * the batch goes on.
   */
  async reconcileDue(system: QuoteLedSystem, limit = RECONCILE_BATCH): Promise<{ followed: number; checked: number }> {
    this.#assertSystem(system);
    if (!(await this.deps.modeOn()) || !this.deps.quoteRequests.isPresent()) return { followed: 0, checked: 0 };
    // Never compared, then compared longest ago: two branches, each served by the partial index
    // on `reconciled_at`, each limited, merged under one limit.
    const branch = (where: string) =>
      `(select "id", "quote_request_id", "opportunity_id", "reconciled_at" from "crm_quote_opportunities"
         where ${where} order by "reconciled_at" asc nulls first limit ?)`;
    const pairs = (
      await this.deps.emFactory().execute<Array<{ quote_request_id: string; opportunity_id: string }>>(
        `select "quote_request_id", "opportunity_id" from (
           ${branch(RECONCILE_NEVER_WHERE)}
           union all
           ${branch(RECONCILE_STALE_WHERE)}
         ) as "due"
         order by "reconciled_at" asc nulls first, "id"
         limit ?`,
        [limit, limit, limit],
      )
    ).map((row) => ({ quoteRequestId: row.quote_request_id, opportunityId: row.opportunity_id }));
    if (pairs.length === 0) return { followed: 0, checked: 0 };
    const quotes = new Map(
      (await this.deps.quoteRequests.findRecords(pairs.map((pair) => pair.quoteRequestId))).map((quote) => [quote.id, quote]),
    );
    let followed = 0;
    // A quote the read port no longer answers (deleted): compared, nothing to follow — stamped, so
    // it rests like any other pair rather than heading every batch and keeping the sweep awake.
    const unanswered = pairs.filter((pair) => !quotes.has(pair.quoteRequestId)).map((pair) => pair.quoteRequestId);
    if (unanswered.length > 0) await this.deps.commandBus.run(stampReconciledCommand(unanswered));
    for (const pair of pairs) {
      const quote = quotes.get(pair.quoteRequestId);
      if (!quote) continue;
      try {
        if ((await this.#follow(pair, quote)) === 'followed') followed += 1;
        await this.deps.catchUp?.(quote);
      } catch (error) {
        this.deps.log.error(
          { err: error, quoteRequestId: pair.quoteRequestId, opportunityId: pair.opportunityId },
          'crm: a quote’s opportunity could not follow its quote; the next sweep retries',
        );
      }
    }
    return { followed, checked: pairs.length };
  }

  async #follow(pair: Pair, quote: QuoteRequestRecord): Promise<ReconcileOutcome> {
    const result = await this.deps.commandBus.run(followQuoteCommand(pair, followedOf(quote)));
    if (result.outcome !== 'no_pairing') await this.deps.afterFollow?.(pair);
    return result.outcome;
  }

  async #pair(quoteRequestId: string): Promise<Pair | null> {
    const rows = await this.deps.emFactory().execute<Array<{ opportunity_id: string | null }>>(
      `select "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ? and "state" = 'created'`,
      [quoteRequestId],
    );
    const opportunityId = rows[0]?.opportunity_id;
    return opportunityId ? { quoteRequestId, opportunityId } : null;
  }

  #assertSystem(system: QuoteLedSystem): void {
    if (!isQuoteLedSystem(system)) throw new Error('The quote reconcile is CRM’s own: it carries quoteLedSystem.');
  }
}
