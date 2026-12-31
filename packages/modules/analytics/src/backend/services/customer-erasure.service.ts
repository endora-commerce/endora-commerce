import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountReadPort } from '@endora-commerce/contracts';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { ERASURE_BATCH, makeEraseAnalyticsForAccountCommand } from '../commands/customer-erasure.command.js';

export const CUSTOMER_ERASURE_SCOPE_REASON = 'analytics: take anonymised customer accounts off their events';

/** How many account ids one read of the daily pass pages over. */
const PAGE = 500;

/**
 * The next page of accounts with events. Steps from account to account in the index on
 * `customer_account_id`, so the read costs one look-up per account, however many events each one has.
 */
const NEXT_ACCOUNTS = `with recursive "accounts" ("id") as (
    (select "customer_account_id" from "analytics_events" where "customer_account_id" > ? order by "customer_account_id" limit 1)
    union all
    select (select "customer_account_id" from "analytics_events"
             where "customer_account_id" > "accounts"."id" order by "customer_account_id" limit 1)
      from "accounts" where "accounts"."id" is not null
  )
  select "id" from "accounts" where "id" is not null limit ${PAGE}`;

export interface AnalyticsCustomerErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'findByIds'>;
  /** From `ctx.erasureGrant`; without it the bus refuses the Command. */
  readonly erasure: ErasureGrant;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

/**
 * Takes anonymised customers off their events (issue #3942): on
 * `customer_account.anonymized.v1` ({@link eraseForAccount}), and once a day for every account that
 * was anonymised earlier, or while this module was off, or that no longer exists ({@link reconcile}).
 * An account that is only deleted can be restored, so its events stay as they are.
 */
export class AnalyticsCustomerErasureService {
  constructor(private readonly deps: AnalyticsCustomerErasureServiceDeps) {}

  async eraseForAccount(customerAccountId: string): Promise<void> {
    await withSystemScope(CUSTOMER_ERASURE_SCOPE_REASON, () => this.#erase(customerAccountId));
  }

  /** Whether any event names an account: yes or no, outside any scope. */
  async hasWork(): Promise<boolean> {
    const [row] = await this.#query<{ any: boolean }>(`select exists (select 1 from "analytics_events" where "customer_account_id" is not null) as "any"`);
    return row?.any === true;
  }

  /**
   * One pass, in the system scope the tick entered. An account that fails is logged and the pass goes
   * on; the next one tries it again.
   */
  async reconcile(): Promise<void> {
    let failed = 0;
    let after = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const rows = await this.#query<{ id: string }>(NEXT_ACCOUNTS, [after]);
      const page = rows.map((row) => row.id);
      const known = page.length === 0 ? [] : await this.deps.customerAccounts.findByIds(page);
      const kept = new Set(known.filter((account) => account.anonymizedAt === null).map((account) => account.id));
      for (const id of page) {
        if (kept.has(id)) continue;
        try {
          await this.#erase(id);
        } catch (error) {
          rethrowIfModuleDisabled(error);
          failed += 1;
          this.deps.log.warn(
            { customerAccountId: id, error: error instanceof Error ? error.message : String(error) },
            'analytics: the erasure for an anonymised customer failed; the pass goes on',
          );
        }
      }
      if (page.length < PAGE) break;
      after = page[page.length - 1]!;
    }
    if (failed > 0) this.deps.log.warn({ failed }, 'analytics: the erasure failed for some anonymised customers; the next pass tries them again');
  }

  async #erase(customerAccountId: string): Promise<void> {
    for (;;) {
      const { clearedEvents } = await this.deps.commandBus.run(makeEraseAnalyticsForAccountCommand(customerAccountId, this.deps.erasure));
      if (clearedEvents < ERASURE_BATCH) return;
    }
  }

  async #query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    return (await this.deps.emFactory().getConnection().execute(sql, params)) as T[];
  }
}
