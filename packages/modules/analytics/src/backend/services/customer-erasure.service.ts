import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { ERASURE_BATCH, makeEraseAnalyticsForAccountCommand } from '../commands/customer-erasure.command.js';

export const CUSTOMER_ERASURE_SCOPE_REASON = 'analytics: take anonymised customer accounts off their events';

/** Before every account id. */
const NO_ACCOUNT = '00000000-0000-0000-0000-000000000000';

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
  select "id" from "accounts" where "id" is not null limit ?`;

export interface AnalyticsCustomerErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  /** From `ctx.erasureGrant`; without it the bus refuses the Command. */
  readonly erasure: ErasureGrant;
}

/**
 * Takes anonymised customers off their events (issue #3942): on
 * `customer_account.anonymized.v1` ({@link eraseForAccount}), and once a day for every account that
 * was anonymised earlier or no longer exists, through the pass this module registers ({@link accounts},
 * {@link erase}; `ctx.erasurePass`, issue #3915), also while the module is off.
 * An account that is only deleted can be restored, so its events stay as they are.
 */
export class AnalyticsCustomerErasureService {
  constructor(private readonly deps: AnalyticsCustomerErasureServiceDeps) {}

  async eraseForAccount(customerAccountId: string): Promise<void> {
    await withSystemScope(CUSTOMER_ERASURE_SCOPE_REASON, () => this.erase(customerAccountId));
  }

  /** Whether any event names an account: yes or no, outside any scope. */
  async hasWork(): Promise<boolean> {
    const [row] = await this.#query<{ any: boolean }>(`select exists (select 1 from "analytics_events" where "customer_account_id" is not null) as "any"`);
    return row?.any === true;
  }

  /** The next page of the accounts with rows here, by id. */
  async accounts({ after, limit }: { readonly after: string | null; readonly limit: number }): Promise<readonly string[]> {
    const rows = await this.#query<{ id: string }>(NEXT_ACCOUNTS, [after ?? NO_ACCOUNT, limit]);
    return rows.map((row) => row.id);
  }

  /** In the scope the caller is in. */
  async erase(customerAccountId: string): Promise<void> {
    for (;;) {
      const { clearedEvents } = await this.deps.commandBus.run(makeEraseAnalyticsForAccountCommand(customerAccountId, this.deps.erasure));
      if (clearedEvents < ERASURE_BATCH) return;
    }
  }

  async #query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    return (await this.deps.emFactory().getConnection().execute(sql, params)) as T[];
  }
}
