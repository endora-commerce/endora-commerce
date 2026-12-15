import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { isQuoteLedMode } from '../domain/quote-led-mode.js';
import type { AutoCreateOutcome } from './opportunity-auto-create-service.js';
import {
  PAIRING_MAX_ATTEMPTS,
  type PairingQuote,
  type QuoteLedPairingService,
} from './quote-led-pairing-service.js';
import { LAST_ERROR_EXPIRED_WHERE, RETRY_DUE_WHERE } from './quote-led-sweep-probe.js';

/**
 * The retry branch of quote-led mode's sweep (`specs/209-quote-led-crm/` research R-03 §4–5):
 * the `failed` rows that are due and the `pending` rows older than five minutes (a crash between
 * the claim and the create), **one row at a time** — each claimed by `for update skip locked
 * limit 1` in a Command of its own, which leases it and counts the run as an attempt — at most
 * {@link SWEEP_MAX_ROWS} a tick, each create bounded by {@link SWEEP_ROW_TIMEOUT_MS}.
 *
 * Each create is constrained to the row's own Organization (the quote read again must belong to
 * it, and the create names it), under the tick's system scope: ruling D-285 keeps an
 * Organization-pinned context off the module surface.
 *
 * The mode is read once per tick: found off, every claimed row is `abandoned` (`mode_off`).
 * A row that has used its attempts is `abandoned` (`attempts_exhausted`) without another run.
 */
export const SWEEP_MAX_ROWS = 50;
export const SWEEP_ROW_TIMEOUT_MS = 30_000;
/** How long a claimed row is hidden from the next claim while its create runs. */
export const SWEEP_LEASE_SECONDS = 120;

export interface ClaimedPairing extends PairingQuote {
  readonly state: 'pending' | 'failed';
  /** After this run was counted. */
  readonly attempts: number;
}

export interface QuoteLedSweepDeps {
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly settings: Pick<SettingsReadPort, 'get'>;
  readonly pairing: Pick<QuoteLedPairingService, 'settle' | 'recordFailure'>;
  /**
   * The create of one row, constrained to the Organization the row is pinned to: a quote found
   * in another Organization is not written (ruling D-285 keeps an Organization-pinned tenant
   * context host-only, so the row's Organization is passed and checked explicitly).
   */
  readonly retry: (quoteRequestId: string, organizationId: string) => Promise<AutoCreateOutcome>;
  readonly timeoutMs?: number;
  readonly maxRows?: number;
  readonly log: { error(context: Record<string, unknown>, message: string): void };
}

export interface SweepReport {
  readonly retried: number;
  readonly abandoned: number;
}

/** How many terminal rows one tick clears the error text of. */
export const LAST_ERROR_PURGE_BATCH = 500;

/**
 * The retention of a pairing's error text (data-model, security review): a terminal row —
 * `skipped` or `abandoned` — keeps `last_error` for `LAST_ERROR_RETENTION_DAYS` days after
 * it settled, then the text is cleared; the code stays. Bounded to {@link LAST_ERROR_PURGE_BATCH}
 * rows a tick, so a backlog drains over several ticks.
 */
export function purgeExpiredPairingErrorsCommand(limit = LAST_ERROR_PURGE_BATCH): Command<number> {
  return {
    action: 'crm.quote_opportunity.purge_errors',
    objectType: 'crm_quote_opportunity',
    objectId: 'sweep',
    run: async ({ em }) => {
      const rows = await em.execute<Array<{ id: string }>>(
        `update "crm_quote_opportunities" set "last_error" = null
          where "id" in (
            select "id" from "crm_quote_opportunities" where ${LAST_ERROR_EXPIRED_WHERE}
             order by "updated_at", "id"
             for update skip locked
             limit ?)
          returning "id"`,
        [limit],
      );
      // Retention bookkeeping: nothing an operator did, and the row's state is unchanged.
      return { result: rows.length, skipAudit: true };
    },
  };
}

/** The claim: the next due row, leased and counted, or nothing. */
export function claimNextPairingCommand(): Command<ClaimedPairing | null> {
  return {
    action: 'crm.quote_opportunity.sweep_claim',
    objectType: 'crm_quote_opportunity',
    objectId: 'sweep',
    run: async ({ em }) => {
      const rows = await em.execute<
        Array<{ quote_request_id: string; quote_business_id: string; organization_id: string; state: 'pending' | 'failed'; attempts: number }>
      >(
        `update "crm_quote_opportunities" q
            set "attempts" = q."attempts" + 1,
                "next_attempt_at" = now() + interval '${SWEEP_LEASE_SECONDS} seconds',
                "first_failed_at" = coalesce(q."first_failed_at", now()),
                "updated_at" = now()
          where q."id" = (
            select "id" from "crm_quote_opportunities"
             where ${RETRY_DUE_WHERE}
             order by "next_attempt_at", "id"
             for update skip locked
             limit 1)
          returning q."quote_request_id", q."quote_business_id", q."organization_id", q."state", q."attempts"`,
      );
      const row = rows[0];
      // Bookkeeping of the retry queue: what the run did is audited by its own Command.
      if (!row) return { result: null, skipAudit: true };
      return {
        result: {
          id: row.quote_request_id,
          businessId: row.quote_business_id,
          organizationId: row.organization_id,
          state: row.state,
          attempts: row.attempts,
        },
        skipAudit: true,
      };
    },
  };
}

export class QuoteLedSweepService {
  constructor(private readonly deps: QuoteLedSweepDeps) {}

  /** The retention branch: clears the error text of terminal rows older than the retention. */
  async purgeExpiredErrors(): Promise<number> {
    return this.deps.commandBus.run(purgeExpiredPairingErrorsCommand());
  }

  async retryDue(): Promise<SweepReport> {
    let retried = 0;
    let abandoned = 0;
    for (let n = 0; n < (this.deps.maxRows ?? SWEEP_MAX_ROWS); n += 1) {
      const row = await this.deps.commandBus.run(claimNextPairingCommand());
      if (!row) break;
      // Asked per row: a batch's rows each take up to the timeout, and an operator may switch
      // the mode off meanwhile.
      if (!(await isQuoteLedMode(this.deps.settings))) {
        await this.deps.pairing.settle(row, 'abandoned', 'mode_off');
        abandoned += 1;
        continue;
      }
      // The run just counted is one more than the stop allows: a row that crashed the process
      // on each of its attempts is given up here rather than run again.
      if (row.attempts > PAIRING_MAX_ATTEMPTS) {
        await this.deps.pairing.settle(row, 'abandoned', 'attempts_exhausted');
        abandoned += 1;
        continue;
      }
      await this.#runBounded(row);
      retried += 1;
    }
    return { retried, abandoned };
  }

  /**
   * One row's create, bounded by the timeout. Whatever becomes of it leaves a trace on the row
   * and in the log: a throw, a timeout, and an answer that created nothing because the quote
   * could not be read or `quote_requests` is absent are each recorded as a failure (logged in
   * full by `recordFailure`), so one row's trouble never aborts the pass. A create still running
   * when the timeout fires is not abandoned: a late success settles the row `created` (its own
   * Command), a late throw is recorded like any other.
   */
  async #runBounded(row: ClaimedPairing): Promise<void> {
    const timeoutMs = this.deps.timeoutMs ?? SWEEP_ROW_TIMEOUT_MS;
    let timer: NodeJS.Timeout | undefined;
    const fail = (error: unknown, options: { minBackoffMs?: number } = {}) =>
      this.deps.pairing.recordFailure(row.id, error, { attemptCounted: true, ...options });
    const run: Promise<{ outcome: AutoCreateOutcome } | { error: unknown }> = Promise.resolve()
      .then(() => this.deps.retry(row.id, row.organizationId))
      .then(
        (outcome) => ({ outcome }),
        (error: unknown) => ({ error }),
      );
    const deadline = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    try {
      const result = await Promise.race([run, deadline]);
      if (result === 'timeout') {
        // The create may still be running: the next attempt waits at least the lease, so no later
        // tick claims the row while this one may yet write it (review 2026-12-12).
        await fail(new Error(`crm: creating the opportunity of quote ${row.id} took longer than ${timeoutMs} ms`), {
          minBackoffMs: SWEEP_LEASE_SECONDS * 1000,
        });
        // Not awaited: the pass goes on; a late throw still reaches the row and the log.
        void run.then(async (late) => {
          if (!('error' in late)) return;
          await fail(late.error).catch((error: unknown) =>
            this.deps.log.error(
              { err: error, lateError: late.error, quoteRequestId: row.id },
              'crm: a late failure of a timed-out opportunity create could not be recorded on its pairing',
            ),
          );
        });
        return;
      }
      if ('error' in result) {
        await fail(result.error);
        return;
      }
      const unread = UNREAD_OUTCOMES[result.outcome as keyof typeof UNREAD_OUTCOMES];
      if (unread !== undefined) await fail(new Error(unread(row)));
    } finally {
      clearTimeout(timer);
    }
  }
}

/** A retry's answer that created nothing because the quote could not be read: why, for the row and the log. */
const UNREAD_OUTCOMES = {
  'document-not-found': (row: ClaimedPairing) =>
    `crm: quote ${row.id} (${row.businessId}) could not be read for its opportunity's create; nothing was written`,
  'owner-absent': (row: ClaimedPairing) =>
    `crm: quote_requests is not present, so quote ${row.id} (${row.businessId}) could not be read; nothing was written`,
} as const;
