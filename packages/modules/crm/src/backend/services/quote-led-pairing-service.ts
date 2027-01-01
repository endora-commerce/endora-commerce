import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { assertMergeWritable } from '@endora-commerce/platform/tenancy';
import type { CrmQuoteOpportunitySkipReason, CrmQuoteOpportunityState } from '../entities/crm-quote-opportunity.entity.js';

/**
 * The quote ↔ Opportunity pairing of quote-led mode (`specs/209-quote-led-crm/` research R-03):
 * one `crm_quote_opportunities` row per quote, the durable record of its creation and the retry
 * queue of a failed one. The bus is best-effort, so the row is claimed first, in a Command of its
 * own, and the create that follows marks it `created` in its own transaction
 * ({@link markPairCreated}). A create that throws is recorded here — never swallowed: the full
 * error goes to the log at `error`, a capped copy to the row — and retried by the sweep.
 */

/** The command outbox's backoff: 30 s doubling per attempt, at most an hour. */
export const PAIRING_BACKOFF_BASE_MS = 30_000;
export const PAIRING_BACKOFF_MAX_MS = 60 * 60_000;
/** Stop conditions (R-03 §5). */
export const PAIRING_MAX_ATTEMPTS = 10;
export const PAIRING_MAX_FAILING_MS = 24 * 60 * 60_000;
/** A `pending` row this old is taken as a crash between the claim and the create. */
export const PAIRING_STALE_PENDING_MS = 5 * 60_000;
/** What the row keeps of an error; the log keeps all of it. */
export const PAIRING_ERROR_MAX = 4000;
export const PAIRING_ERROR_CODE_MAX = 64;

/** The pause before attempt `attempts + 1`, given `attempts` failures so far (≥ 1). */
export function pairingBackoffMs(attempts: number): number {
  return Math.min(PAIRING_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), PAIRING_BACKOFF_MAX_MS);
}

/** Whether a row with `attempts` failures, the first at `firstFailedAt`, is given up at `now`. */
export function pairingExhausted(attempts: number, firstFailedAt: Date, now: Date): boolean {
  return attempts >= PAIRING_MAX_ATTEMPTS || now.getTime() - firstFailedAt.getTime() >= PAIRING_MAX_FAILING_MS;
}

/** The code and message of whatever was thrown, as the row stores them. */
export function pairingErrorColumns(error: unknown): { code: string | null; message: string } {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof (error as { code: unknown }).code === 'string'
      ? (error as { code: string }).code
      : error instanceof Error
        ? error.name
        : null;
  const message =
    error instanceof Error ? `${error.message}${error.stack ? `\n${error.stack}` : ''}` : String(error);
  return {
    code: code === null ? null : code.slice(0, PAIRING_ERROR_CODE_MAX),
    message: message.slice(0, PAIRING_ERROR_MAX),
  };
}

/** The quote a pairing is claimed for — by value; `quote_requests` owns it. */
export interface PairingQuote {
  readonly id: string;
  readonly businessId: string;
  readonly organizationId: string;
}

export type ClaimOutcome = 'claimed' | 'exists';
export type FailureOutcome = { state: Extract<CrmQuoteOpportunityState, 'failed' | 'abandoned'>; attempts: number };

export interface QuoteLedPairingServiceDeps {
  readonly commandBus: Pick<CommandBus, 'run'>;
  /** Error-level log: the full error, the quote id, never the quote's lines or text. */
  readonly error: (fields: Record<string, unknown>, message: string) => void;
  readonly now?: () => Date;
}

/**
 * Inside the create Command's own transaction: the claimed row becomes `created` with its
 * Opportunity, and the error columns are emptied (R-03). Answers whether a row was marked — a
 * row that is no longer `pending` or `failed` (abandoned meanwhile) is left as it is.
 */
export async function markPairCreated(em: EntityManager, quoteRequestId: string, opportunityId: string): Promise<boolean> {
  const rows = await em.execute<Array<{ id: string }>>(
    `update "crm_quote_opportunities"
        set "state" = 'created', "opportunity_id" = ?, "skip_reason" = null, "last_error" = null,
            "last_error_code" = null, "next_attempt_at" = null, "updated_at" = now()
      where "quote_request_id" = ? and "state" in ('pending', 'failed')
      returning "id"`,
    [opportunityId, quoteRequestId],
  );
  return rows.length > 0;
}

export class QuoteLedPairingService {
  constructor(private readonly deps: QuoteLedPairingServiceDeps) {}

  #now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }

  /**
   * `crm.quote_opportunity.claim` — the row, `pending`, due for the sweep after
   * {@link PAIRING_STALE_PENDING_MS}. The unique quote key makes the event idempotent (FR-012):
   * a second claim writes nothing and answers `exists`.
   */
  async claim(quote: PairingQuote): Promise<ClaimOutcome> {
    const due = new Date(this.#now().getTime() + PAIRING_STALE_PENDING_MS);
    const command: Command<ClaimOutcome> = {
      action: 'crm.quote_opportunity.claim',
      objectType: 'crm_quote_opportunity',
      objectId: quote.id,
      run: async ({ em }) => {
        // The Organization is written in SQL: a merge's freeze is asked first (FR-047).
        assertMergeWritable('organization', quote.organizationId);
        const rows = await em.execute<Array<{ id: string }>>(
          `insert into "crm_quote_opportunities"
             ("id", "quote_request_id", "quote_business_id", "organization_id", "state", "attempts",
              "next_attempt_at", "created_at", "updated_at")
           values (gen_random_uuid(), ?, ?, ?, 'pending', 0, ?, now(), now())
           on conflict ("quote_request_id") do nothing
           returning "id"`,
          [quote.id, quote.businessId.slice(0, 64), quote.organizationId, due],
        );
        if (rows.length === 0) return { result: 'exists', skipAudit: true };
        return {
          result: 'claimed',
          before: null,
          after: { quoteRequestId: quote.id, organizationId: quote.organizationId, state: 'pending' },
        };
      },
    };
    return this.deps.commandBus.run(command);
  }

  /**
   * A create that threw: logged in full, then `failed` with the next attempt scheduled — or
   * `abandoned` (`attempts_exhausted`) after {@link PAIRING_MAX_ATTEMPTS} attempts or
   * {@link PAIRING_MAX_FAILING_MS} since the first failure. A row no longer `pending`/`failed`
   * is left alone and answers `null`.
   */
  async recordFailure(
    quoteRequestId: string,
    error: unknown,
    options: {
      attemptCounted?: boolean;
      /** The earliest the next attempt may be — the sweep's lease, for a create that timed out but may still run. */
      minBackoffMs?: number;
    } = {},
  ): Promise<FailureOutcome | null> {
    const now = this.#now();
    const columns = pairingErrorColumns(error);
    const outcome = await this.deps.commandBus.run<FailureOutcome | null>({
      action: 'crm.quote_opportunity.record_failure',
      objectType: 'crm_quote_opportunity',
      objectId: quoteRequestId,
      run: async ({ em }) => {
        const [row] = await em.execute<Array<{ attempts: number; first_failed_at: Date | null; state: string }>>(
          `select "attempts", "first_failed_at", "state" from "crm_quote_opportunities"
            where "quote_request_id" = ? for update`,
          [quoteRequestId],
        );
        if (!row || (row.state !== 'pending' && row.state !== 'failed')) return { result: null, skipAudit: true };
        // The sweep counts its run when it claims the row; a subscriber's first try is counted here.
        const attempts = options.attemptCounted ? row.attempts : row.attempts + 1;
        const firstFailedAt = row.first_failed_at ? new Date(row.first_failed_at) : now;
        const exhausted = pairingExhausted(attempts, firstFailedAt, now);
        await em.execute(
          `update "crm_quote_opportunities"
              set "state" = ?, "skip_reason" = ?, "attempts" = ?, "last_error_code" = ?, "last_error" = ?,
                  "first_failed_at" = ?, "next_attempt_at" = ?, "updated_at" = now()
            where "quote_request_id" = ?`,
          [
            exhausted ? 'abandoned' : 'failed',
            exhausted ? 'attempts_exhausted' : null,
            attempts,
            columns.code,
            columns.message,
            firstFailedAt,
            exhausted ? null : new Date(now.getTime() + Math.max(pairingBackoffMs(attempts), options.minBackoffMs ?? 0)),
            quoteRequestId,
          ],
        );
        const result: FailureOutcome = { state: exhausted ? 'abandoned' : 'failed', attempts };
        return {
          result,
          before: { state: row.state, attempts: row.attempts },
          after: { state: result.state, attempts, lastErrorCode: columns.code },
        };
      },
    });
    if (outcome === null) {
      // The row left `pending`/`failed` meanwhile (created by a late create, or abandoned): the
      // failure is not recorded on it, but it is logged in full all the same.
      this.deps.error(
        { quoteRequestId, err: error },
        'crm: creating the opportunity of a quote failed, but its pairing is no longer pending or failed; nothing was recorded on it',
      );
      return null;
    }
    this.deps.error(
      { quoteRequestId, attempts: outcome.attempts, state: outcome.state, err: error },
      outcome.state === 'abandoned'
        ? 'crm: creating the opportunity of a quote failed for the last time; the pairing is abandoned'
        : 'crm: creating the opportunity of a quote failed; the sweep retries it',
    );
    return outcome;
  }

  /**
   * A row that will never get an Opportunity: `skipped` (no currency, already linked, a field
   * rule — logged by the caller, never retried) or `abandoned` (`mode_off` found by the sweep).
   * A row already `created` is never touched.
   */
  async settle(
    quote: PairingQuote,
    state: Extract<CrmQuoteOpportunityState, 'skipped' | 'abandoned'>,
    reason: CrmQuoteOpportunitySkipReason,
  ): Promise<boolean> {
    return this.deps.commandBus.run<boolean>({
      action: 'crm.quote_opportunity.settle',
      objectType: 'crm_quote_opportunity',
      objectId: quote.id,
      run: async ({ em }) => {
        // The Organization is written in SQL: a merge's freeze is asked first (FR-047).
        assertMergeWritable('organization', quote.organizationId);
        const rows = await em.execute<Array<{ id: string }>>(
          `insert into "crm_quote_opportunities"
             ("id", "quote_request_id", "quote_business_id", "organization_id", "state", "skip_reason",
              "attempts", "created_at", "updated_at")
           values (gen_random_uuid(), ?, ?, ?, ?, ?, 0, now(), now())
           on conflict ("quote_request_id") do update
             set "state" = excluded."state", "skip_reason" = excluded."skip_reason",
                 "next_attempt_at" = null, "updated_at" = now()
             where "crm_quote_opportunities"."state" in ('pending', 'failed')
           returning "id"`,
          [quote.id, quote.businessId.slice(0, 64), quote.organizationId, state, reason],
        );
        if (rows.length === 0) return { result: false, skipAudit: true };
        return { result: true, before: null, after: { quoteRequestId: quote.id, state, skipReason: reason } };
      },
    });
  }
}
