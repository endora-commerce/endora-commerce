import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { makeErasePushDataForAccountCommand } from '../commands/push-customer-erasure.command.js';

export const CUSTOMER_ERASURE_SCOPE_REASON = 'pwa: delete the push subscriptions of anonymised customer accounts';

/** Before every account id. */
const NO_ACCOUNT = '00000000-0000-0000-0000-000000000000';

/** The accounts this module holds rows of. */
const ACCOUNTS = `select "customer_account_id" as "id" from "push_subscriptions" where "customer_account_id" is not null
  union select "customer_account_id" from "push_notification_preferences"`;

export interface PushCustomerErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  /** From `ctx.erasureGrant`; without it the bus refuses the Command. */
  readonly erasure: ErasureGrant;
}

/**
 * Deletes the push subscriptions of anonymised customers (issue #3935): on
 * `customer_account.anonymized.v1` ({@link eraseForAccount}), and once a day for every account that
 * was anonymised earlier or no longer exists, through the pass this module registers ({@link accounts},
 * {@link erase}; `ctx.erasurePass`, issue #3915), also while the module is off.
 * An account that is only deleted can be restored, so its rows stay.
 */
export class PushCustomerErasureService {
  constructor(private readonly deps: PushCustomerErasureServiceDeps) {}

  async eraseForAccount(customerAccountId: string): Promise<void> {
    await withSystemScope(CUSTOMER_ERASURE_SCOPE_REASON, () => this.erase(customerAccountId));
  }

  /** Whether any account has rows here: yes or no, outside any scope. */
  async hasWork(): Promise<boolean> {
    const [row] = await this.#query<{ any: boolean }>(`select exists (${ACCOUNTS}) as "any"`);
    return row?.any === true;
  }

  /** The next page of the accounts with rows here, by id. */
  async accounts({ after, limit }: { readonly after: string | null; readonly limit: number }): Promise<readonly string[]> {
    const rows = await this.#query<{ id: string }>(
      `select distinct "id" from (${ACCOUNTS}) as "accounts" where "id" > ? order by "id" limit ?`,
      [after ?? NO_ACCOUNT, limit],
    );
    return rows.map((row) => row.id);
  }

  /** In the scope the caller is in. */
  async erase(customerAccountId: string): Promise<void> {
    await this.deps.commandBus.run(makeErasePushDataForAccountCommand(customerAccountId, this.deps.erasure));
  }

  async #query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    return (await this.deps.emFactory().getConnection().execute(sql, params)) as T[];
  }
}
