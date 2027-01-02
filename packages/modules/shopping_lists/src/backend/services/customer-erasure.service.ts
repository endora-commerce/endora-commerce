import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { makeEraseShoppingListsForAccountCommand } from '../commands/customer-erasure.command.js';

export const CUSTOMER_ERASURE_SCOPE_REASON = 'shopping_lists: delete the shopping lists of anonymised customer accounts';

/** Before every account id. */
const NO_ACCOUNT = '00000000-0000-0000-0000-000000000000';

export interface ShoppingListsCustomerErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  /** From `ctx.erasureGrant`; without it the bus refuses the Command. */
  readonly erasure: ErasureGrant;
}

/**
 * Deletes the shopping lists of anonymised customers (issue #3942): on
 * `customer_account.anonymized.v1` ({@link eraseForAccount}), and once a day for every account that
 * was anonymised earlier or no longer exists, through the pass this module registers ({@link accounts},
 * {@link erase}; `ctx.erasurePass`, issue #3915), also while the module is off.
 * An account that is only deleted can be restored, so its rows stay.
 */
export class ShoppingListsCustomerErasureService {
  constructor(private readonly deps: ShoppingListsCustomerErasureServiceDeps) {}

  async eraseForAccount(customerAccountId: string): Promise<void> {
    await withSystemScope(CUSTOMER_ERASURE_SCOPE_REASON, () => this.erase(customerAccountId));
  }

  /** Whether any account has rows here: yes or no, outside any scope. */
  async hasWork(): Promise<boolean> {
    const [row] = await this.#query<{ any: boolean }>(`select exists (select 1 from "shopping_lists") as "any"`);
    return row?.any === true;
  }

  /** The next page of the accounts with rows here, by id. */
  async accounts({ after, limit }: { readonly after: string | null; readonly limit: number }): Promise<readonly string[]> {
    const rows = await this.#query<{ id: string }>(
      `select distinct "customer_account_id" as "id" from "shopping_lists"
        where "customer_account_id" > ? order by "id" limit ?`,
      [after ?? NO_ACCOUNT, limit],
    );
    return rows.map((row) => row.id);
  }

  /** In the scope the caller is in. */
  async erase(customerAccountId: string): Promise<void> {
    await this.deps.commandBus.run(makeEraseShoppingListsForAccountCommand(customerAccountId, this.deps.erasure));
  }

  async #query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    return (await this.deps.emFactory().getConnection().execute(sql, params)) as T[];
  }
}
