import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { makeRecordTaxIdValidationCommand } from '../commands/organization-tax-id-validation.command.js';
import type { ViesAvailability } from '../integrations/vies-client.js';
import type { RegistryPlSources } from '../registry-lookup/company-registry-port.js';
import type { RegistryLookupStore } from '../registry-lookup/registry-lookup-store.js';
import {
  TAX_ID_RETRY_BATCH,
  TAX_ID_RETRY_CALL_GAP_MS,
  TAX_ID_RETRY_GIVE_UP_AFTER_MS,
  TAX_ID_RETRY_LEASE_MS,
  TAX_ID_RETRY_TIMEOUT_MS,
  TAX_ID_RETRY_UNAVAILABLE_DELAY_MS,
  taxIdRetryTarget,
  withinRetryLimit,
} from '../registry-lookup/retry-schedule.js';
import { emitTaxIdValidationResolved } from './organization-tax-id-validation-service.js';
import type { OrganizationEventBus } from './registration-service.js';
import type { VatValidator } from './vat-validator-port.js';

/** One Organization a worker has taken: `lease` is the `taxIdRetryAt` it put there. */
interface Claim {
  readonly id: string;
  readonly taxId: string;
  readonly country: string | null;
  readonly since: Date;
  readonly lease: Date;
}

export interface TaxIdRetryServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: { run<T>(command: Command<T>): Promise<T> };
  /** The clients "Validate now" uses, so one throttle stands before each registry. */
  readonly clients: () => { readonly vies: VatValidator & Partial<ViesAvailability>; readonly mfPl: VatValidator };
  readonly budgets: Pick<RegistryLookupStore, 'consumeRetryBudget' | 'budgetWindowEnd'>;
  /** The setting for Polish sources; read once a run. */
  readonly readPlSources: () => Promise<RegistryPlSources>;
  readonly events?: Pick<OrganizationEventBus, 'emit'>;
  readonly log: PlatformLogger;
  /** Tests only. */
  readonly now?: () => Date;
  readonly pause?: (ms: number) => Promise<void>;
}

export interface TaxIdRetryRun {
  readonly answered: number;
  readonly unanswered: number;
  /** Put off without using an attempt: the registry said it is unavailable or busy, or the budget is spent. */
  readonly postponed: number;
  /** The Organization changed while the registry was asked, or no registry covers its tax ID. */
  readonly dropped: number;
}

/**
 * Issue #1878 — repeats the tax-ID lookups a registry did not answer, one call
 * at a time. The schedule is on the Organization and `retry-schedule.ts` holds
 * its numbers.
 *
 * A worker takes an Organization by moving its `taxIdRetryAt` on, so a second
 * one does not take it too, and one that dies leaves it to be taken again
 * without an attempt having been used. The same value is what the Command
 * compares before it stores the answer. Nothing is taken once the time limit
 * has passed, which is also what ends the attempts that fail every time and
 * those that waited while the module or the worker was off. Every method runs in the system scope
 * the worker opened.
 */
export class TaxIdRetryService {
  readonly #now: () => Date;
  readonly #pause: (ms: number) => Promise<void>;

  constructor(private readonly deps: TaxIdRetryServiceDeps) {
    this.#now = deps.now ?? (() => new Date());
    this.#pause = deps.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async hasDue(): Promise<boolean> {
    const rows = await this.deps
      .emFactory()
      .execute<unknown[]>(`select 1 from "organizations" where ${DUE} limit 1`, [this.#now()]);
    return rows.length > 0;
  }

  async runDue(): Promise<TaxIdRetryRun> {
    const run = { answered: 0, unanswered: 0, postponed: 0, dropped: 0 };
    let unavailable: Promise<ReadonlySet<string>> | undefined;
    const unavailableCountries = (): Promise<ReadonlySet<string>> =>
      (unavailable ??= this.deps.clients().vies.unavailableCountries?.() ?? Promise.resolve(new Set<string>()));
    let asked = false;
    await this.#closeExpired();
    const plSources = await this.deps.readPlSources();

    for (let taken = 0; taken < TAX_ID_RETRY_BATCH; taken += 1) {
      const claim = await this.#claim();
      if (!claim) break;
      const target = taxIdRetryTarget(claim.taxId, claim.country, plSources);
      if (!target) {
        await this.#reschedule(claim, null, null);
        run.dropped += 1;
        continue;
      }
      if (target.provider === 'vies' && (await unavailableCountries()).has(target.country)) {
        await this.#postpone(claim, this.#in(TAX_ID_RETRY_UNAVAILABLE_DELAY_MS));
        run.postponed += 1;
        continue;
      }
      const budget = await this.deps.budgets.consumeRetryBudget(target.provider);
      if (!budget.ok) {
        await this.#postpone(claim, budget.until);
        run.postponed += 1;
        continue;
      }

      if (asked) await this.#pause(TAX_ID_RETRY_CALL_GAP_MS);
      asked = true;
      try {
        run[await this.#ask(claim, target)] += 1;
      } catch (error) {
        rethrowIfModuleDisabled(error);
        // The lease runs out and the Organization is taken again, with no attempt used.
        this.deps.log.warn(
          { organizationId: claim.id, error: error instanceof Error ? error.message : String(error) },
          'organizations: an automatic tax-ID lookup could not be stored',
        );
      }
    }
    return run;
  }

  async #ask(claim: Claim, target: NonNullable<ReturnType<typeof taxIdRetryTarget>>): Promise<keyof TaxIdRetryRun> {
    const clients = this.deps.clients();
    const client = target.provider === 'vies' ? clients.vies : clients.mfPl;
    const result = await client.validate({
      taxId: `${target.country}${target.number}`,
      countryCode: target.country,
      timeoutMs: TAX_ID_RETRY_TIMEOUT_MS,
    });
    // The registry answered that it cannot answer now, which uses no attempt. The White List's daily limit says when.
    if (result.outcome === 'deferred' && result.errorKind !== null && REGISTRY_BUSY.has(result.errorKind)) {
      const until =
        result.errorKind === 'rate_limited'
          ? this.deps.budgets.budgetWindowEnd(target.provider)
          : this.#in(TAX_ID_RETRY_UNAVAILABLE_DELAY_MS);
      await this.#postpone(claim, until);
      return 'postponed';
    }
    const written = await this.deps.commandBus.run(
      makeRecordTaxIdValidationCommand({
        organizationId: claim.id,
        provider: target.provider,
        taxId: claim.taxId,
        result,
        // Nobody asked for the name to be replaced.
        applyAutoFill: false,
        actorAdminUserId: null,
        retryClaim: claim.lease,
      }),
    );
    if (written.record === null) return 'dropped';
    emitTaxIdValidationResolved(this.deps.events, claim.id, written, result.outcome);
    return result.outcome === 'deferred' ? 'unanswered' : 'answered';
  }

  /** Ends the attempts whose time limit has passed; the panel then says that nothing more is asked. */
  async #closeExpired(): Promise<void> {
    // command-coverage-ignore: when the lookup is repeated, not business data, as in `#claim`.
    await this.deps
      .emFactory()
      .execute(`update "organizations" set "tax_id_retry_at" = null where "tax_id_retry_at" <= ? and "tax_id_retry_since" < ?`, [
        this.#now(),
        this.#limit(),
      ]);
  }

  /** Takes the one that has waited longest, passing over what another worker is taking. */
  async #claim(): Promise<Claim | null> {
    const lease = this.#in(TAX_ID_RETRY_LEASE_MS);
    // Which worker has the Organization is not business data, so no Command; what the
    // registry answers is written by `organization.tax_id_validation`.
    const [row] = await this.deps.emFactory().execute<
      Array<{ id: string; tax_id: string; country: string | null; since: Date | string }>
    >(
      `update "organizations" set "tax_id_retry_at" = ?
        where "id" = (select "id" from "organizations" where ${DUE} and "tax_id_retry_since" >= ?
                       order by "tax_id_retry_at" limit 1 for update skip locked)
        returning "id", "tax_id", "registered_address"->>'country' as "country",
                  "tax_id_retry_since" as "since"`,
      [lease, this.#now(), this.#limit()],
    );
    return row ? { id: row.id, taxId: row.tax_id, country: row.country, since: new Date(row.since), lease } : null;
  }

  async #postpone(claim: Claim, until: Date): Promise<void> {
    await this.#reschedule(claim, withinRetryLimit(until, claim.since), claim.since);
  }

  /** Only while the claim stands. */
  async #reschedule(claim: Claim, at: Date | null, since: Date | null): Promise<void> {
    // command-coverage-ignore: when the lookup is repeated, not business data, as in `#claim`.
    await this.deps
      .emFactory()
      .execute(
        `update "organizations" set "tax_id_retry_at" = ?, "tax_id_retry_since" = ? where "id" = ? and "tax_id_retry_at" = ?`,
        [at, since, claim.id, claim.lease],
      );
  }

  /** Attempts for lookups first left unanswered before this are over. */
  #limit(): Date {
    return this.#in(-TAX_ID_RETRY_GIVE_UP_AFTER_MS);
  }

  #in(ms: number): Date {
    return new Date(this.#now().getTime() + ms);
  }
}

/** Error kinds by which a registry says that it is unavailable or busy; a VIES `TIMEOUT` is an attempt. */
const REGISTRY_BUSY: ReadonlySet<string> = new Set([
  'rate_limited',
  'provider_maintenance',
  'vies_ms_unavailable',
  'vies_service_unavailable',
  'vies_ms_max_concurrent_req',
  'vies_global_max_concurrent_req',
]);

const DUE = `"tax_id_retry_at" <= ? and "tax_id" is not null and "deleted_at" is null
         and "status" in ('pending_verification', 'active')`;
