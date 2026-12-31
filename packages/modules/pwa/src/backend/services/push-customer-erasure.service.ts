import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountReadPort } from '@endora-commerce/contracts';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { makeErasePushDataForAccountCommand } from '../commands/push-customer-erasure.command.js';

export const CUSTOMER_ERASURE_SCOPE_REASON = 'pwa: delete the push subscriptions of anonymised customer accounts';

/** How many account ids one read of the daily pass pages over. */
const PAGE = 500;

/** The accounts this module holds rows of. */
const ACCOUNTS = `select "customer_account_id" as "id" from "push_subscriptions" where "customer_account_id" is not null
  union select "customer_account_id" from "push_notification_preferences"`;

export interface PushCustomerErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'findByIds'>;
  /** From `ctx.erasureGrant`; without it the bus refuses the Command. */
  readonly erasure: ErasureGrant;
}

/**
 * Deletes the push subscriptions of anonymised customers (issue #3935): on
 * `customer_account.anonymized.v1` ({@link eraseForAccount}), and once a day for every account that
 * was anonymised earlier, or while this module was off, or that no longer exists ({@link reconcile}).
 * An account that is only deleted can be restored, so its rows stay.
 */
export class PushCustomerErasureService {
  constructor(private readonly deps: PushCustomerErasureServiceDeps) {}

  async eraseForAccount(customerAccountId: string): Promise<void> {
    await withSystemScope(CUSTOMER_ERASURE_SCOPE_REASON, () => this.#erase(customerAccountId));
  }

  /** Whether any account has rows here: yes or no, outside any scope. */
  async hasWork(): Promise<boolean> {
    const [row] = await this.#query<{ any: boolean }>(`select exists (${ACCOUNTS}) as "any"`);
    return row?.any === true;
  }

  /** One pass, in the system scope the tick entered. */
  async reconcile(): Promise<void> {
    let after = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const rows = await this.#query<{ id: string }>(
        `select distinct "id" from (${ACCOUNTS}) as "accounts" where "id" > ? order by "id" limit ${PAGE}`,
        [after],
      );
      const page = rows.map((row) => row.id);
      const known = page.length === 0 ? [] : await this.deps.customerAccounts.findByIds(page);
      const kept = new Set(known.filter((account) => account.anonymizedAt === null).map((account) => account.id));
      for (const id of page) if (!kept.has(id)) await this.#erase(id);
      if (page.length < PAGE) return;
      after = page[page.length - 1]!;
    }
  }

  async #erase(customerAccountId: string): Promise<void> {
    await this.deps.commandBus.run(makeErasePushDataForAccountCommand(customerAccountId, this.deps.erasure));
  }

  async #query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    return (await this.deps.emFactory().getConnection().execute(sql, params)) as T[];
  }
}
