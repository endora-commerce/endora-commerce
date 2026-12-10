import type { EntityManager } from '@mikro-orm/postgresql';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { isQuoteLedMode } from '../domain/quote-led-mode.js';
import { QUOTE_LED_SEED_KEY } from '../domain/quote-led-seed.js';
import { anyRowExists, type WorkRows } from './scheduled-work-probe.js';

/**
 * `specs/209-quote-led-crm/` research R-03, R-05, R-07 — the rows each branch of quote-led mode's
 * sweep acts on, written once and read both by the branch and by {@link QuoteLedSweepProbe}, so
 * the question asked before a tick cannot drift from the pass it gates (the
 * `event-reminder-service.ts` pattern, issue #120).
 */

/**
 * How long a reconciled pair rests before the sweep compares it with its quote again. The sweep
 * is the safety net: a change a quote announces is followed at once by its event (FR-019), so
 * the cadence only bounds how long a change no event announced can go unseen (research R-07).
 */
export const RECONCILE_DUE_AFTER_SECONDS = 3600;

/** How long a terminal pair keeps its last error text before the sweep clears it (data-model). */
export const LAST_ERROR_RETENTION_DAYS = 90;

/** `failed` rows that are due and `pending` rows whose lease ran out: the retry branch. */
export const RETRY_DUE_WHERE = `"state" in ('pending', 'failed') and "next_attempt_at" <= now()`;

const RECONCILABLE = `"state" = 'created' and "opportunity_id" is not null`;

/**
 * The reconcile's due rows, as two branches rather than one `or`: each is an index condition on
 * `crm_quote_opportunities_reconciled_at_index`, which an `is null or <` over the column is not.
 * {@link RECONCILE_NEVER_WHERE}: `created` pairs never compared.
 */
export const RECONCILE_NEVER_WHERE = `${RECONCILABLE} and "reconciled_at" is null`;

/** `created` pairs compared longer ago than {@link RECONCILE_DUE_AFTER_SECONDS}. */
export const RECONCILE_STALE_WHERE =
  `${RECONCILABLE} and "reconciled_at" < now() - interval '${RECONCILE_DUE_AFTER_SECONDS} seconds'`;

/** Terminal pairs whose error text has outlived {@link LAST_ERROR_RETENTION_DAYS}. */
export const LAST_ERROR_EXPIRED_WHERE =
  `"state" in ('skipped', 'abandoned') and "last_error" is not null and ` +
  `"updated_at" < now() - interval '${LAST_ERROR_RETENTION_DAYS} days'`;

const pairs = (where: string): WorkRows => ({ from: `from "crm_quote_opportunities" where ${where}`, params: [] });

/** The defaults are not seeded yet: no mark. */
const UNSEEDED: WorkRows = {
  from: `from (values (1)) as "probe" ("one") where not exists (select 1 from "crm_seed_marks" where "key" = ?)`,
  params: [QUOTE_LED_SEED_KEY],
};

export interface QuoteLedSweepProbeDeps {
  readonly emFactory: () => EntityManager;
  readonly settings: Pick<SettingsReadPort, 'get'>;
}

/**
 * Whether a tick of the sweep has anything to do — one bit, asked **outside any tenant scope**,
 * so an idle tick enters no system scope, writes no escape-hatch audit record and takes no seed
 * lock. The retry and the purge run whatever the mode (a retry found off abandons its row);
 * seeding and the reconcile only while it is on.
 */
export class QuoteLedSweepProbe {
  constructor(private readonly deps: QuoteLedSweepProbeDeps) {}

  async hasWork(): Promise<boolean> {
    const modeOn = await isQuoteLedMode(this.deps.settings);
    return anyRowExists(this.deps.emFactory(), [
      pairs(RETRY_DUE_WHERE),
      pairs(LAST_ERROR_EXPIRED_WHERE),
      ...(modeOn ? [UNSEEDED, pairs(RECONCILE_NEVER_WHERE), pairs(RECONCILE_STALE_WHERE)] : []),
    ]);
  }
}
