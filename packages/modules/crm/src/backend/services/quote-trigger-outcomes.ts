import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import type { CrmQuoteTriggerOutcomeKind } from '../entities/crm-quote-trigger-outcome.entity.js';

/**
 * One row of `crm_quote_trigger_outcomes` (`specs/203-quote-led-crm/` research R-06): what one
 * quote trigger did to the quote's Opportunity. The rows are the trigger's own record; the
 * Command that writes one is audited only for an outcome the Opportunity's history shows.
 */
export interface QuoteTriggerOutcomeRow {
  readonly opportunityId: string;
  readonly quoteRequestId: string;
  readonly triggerCode: string;
  readonly outcome: CrmQuoteTriggerOutcomeKind;
  readonly targetStatusCode: string | null;
  /** The refusal code, exactly when `outcome` is `skipped`. */
  readonly detail?: string | null;
}

/**
 * Writes `row` inside the caller's transaction. A settled row (anything but `skipped`) is at most
 * one per trigger per Opportunity — the partial unique index — so a second answers `false` and
 * writes nothing: the trigger was handled already. A settled `shared` also claims the pair's
 * `shared_trigger_at`, so the first response fires once (Q9).
 */
export async function writeQuoteTriggerOutcome(em: EntityManager, row: QuoteTriggerOutcomeRow): Promise<boolean> {
  const settled = row.outcome !== 'skipped';
  const inserted = await em.execute<Array<{ id: string }>>(
    `insert into "crm_quote_trigger_outcomes"
       ("id", "opportunity_id", "quote_request_id", "trigger_code", "target_status_code", "outcome", "detail",
        "occurred_at")
     values (gen_random_uuid(), ?, ?, ?, ?, ?, ?, now())
     ${settled ? `on conflict ("opportunity_id", "trigger_code") where "outcome" <> 'skipped' do nothing` : ''}
     returning "id"`,
    [
      row.opportunityId,
      row.quoteRequestId,
      row.triggerCode,
      row.targetStatusCode,
      row.outcome,
      row.outcome === 'skipped' ? skippedDetail(row.detail) : null,
    ],
  );
  if (inserted.length === 0) return false;
  if (settled && row.triggerCode === 'shared') {
    await em.execute(
      `update "crm_quote_opportunities" set "shared_trigger_at" = now(), "updated_at" = now()
        where "quote_request_id" = ? and "shared_trigger_at" is null`,
      [row.quoteRequestId],
    );
  }
  return true;
}

/**
 * `crm.quote_trigger.outcome` — one outcome that moved nothing.
 *
 * Audited — and so in the Opportunity's history — only when the quote moved on and its
 * Opportunity did not, for a reason an operator can act on (`specs/203-quote-led-crm/` T062):
 * the move was refused (`skipped`, with the refusal's code) or the Opportunity was already
 * closed (`ignored_closed`). An `unmapped` trigger is the configuration working as set, and is
 * not shown; a row not written (already settled) records nothing.
 */
export function quoteTriggerOutcomeCommand(row: QuoteTriggerOutcomeRow): Command<boolean> {
  return {
    action: 'crm.quote_trigger.outcome',
    objectType: 'crm_opportunity',
    objectId: row.opportunityId,
    run: async ({ em }) => {
      const written = await writeQuoteTriggerOutcome(em, row);
      if (!written || (row.outcome !== 'skipped' && row.outcome !== 'ignored_closed')) {
        return { result: written, skipAudit: true };
      }
      return {
        result: written,
        after: {
          triggerOutcome: row.outcome,
          triggerCode: row.triggerCode,
          triggerQuoteRequestId: row.quoteRequestId,
          triggerTargetStatus: row.targetStatusCode,
          triggerRefusal: row.outcome === 'skipped' ? skippedDetail(row.detail) : null,
        },
      };
    },
  };
}

/** The settled outcome a trigger already has on the Opportunity, if any. */
export async function settledQuoteTriggerOutcome(
  em: EntityManager,
  opportunityId: string,
  triggerCode: string,
): Promise<{ outcome: CrmQuoteTriggerOutcomeKind; targetStatusCode: string | null } | null> {
  const rows = await em.execute<Array<{ outcome: CrmQuoteTriggerOutcomeKind; target_status_code: string | null }>>(
    `select "outcome", "target_status_code" from "crm_quote_trigger_outcomes"
      where "opportunity_id" = ? and "trigger_code" = ? and "outcome" <> 'skipped' limit 1`,
    [opportunityId, triggerCode],
  );
  const row = rows[0];
  return row ? { outcome: row.outcome, targetStatusCode: row.target_status_code } : null;
}

/**
 * Whether the trigger's **latest** outcome on the Opportunity is already this very refusal — a
 * `skipped` row with the same stage and code. A refusal repeated by the sweep's catch-up (or a
 * caller firing again) is then the same fact, not a new one: no row, no log, no history entry.
 */
export async function repeatsLatestSkip(
  em: EntityManager,
  opportunityId: string,
  triggerCode: string,
  targetStatusCode: string,
  detail: string,
): Promise<boolean> {
  const rows = await em.execute<Array<{ outcome: CrmQuoteTriggerOutcomeKind; target_status_code: string | null; detail: string | null }>>(
    `select "outcome", "target_status_code", "detail" from "crm_quote_trigger_outcomes"
      where "opportunity_id" = ? and "trigger_code" = ?
      order by "occurred_at" desc, "id" desc limit 1`,
    [opportunityId, triggerCode],
  );
  const latest = rows[0];
  return (
    latest?.outcome === 'skipped' &&
    latest.target_status_code === targetStatusCode &&
    latest.detail === skippedDetail(detail)
  );
}

/** The refusal code as a `skipped` row stores it. */
function skippedDetail(detail: string | null | undefined): string {
  return (detail ?? 'refused').slice(0, 64);
}

/** Thrown inside the transition Command when the trigger was settled meanwhile: nothing commits. */
export class QuoteTriggerAlreadySettled extends Error {
  constructor(readonly triggerCode: string) {
    super(`Quote trigger "${triggerCode}" was settled on this opportunity already.`);
    this.name = 'QuoteTriggerAlreadySettled';
  }
}
