import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CustomerAccountValueChangeReadPort,
  CustomerAccountValueChangeRecord,
  CustomerAccountValueState,
} from '@endora-commerce/contracts';
import { changedRecordValues } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { CustomerAccountValueChange } from '../entities/customer-account-value-change.entity.js';
import type { CustomerAccount } from '../entities/customer-account.entity.js';

/**
 * A customer account's value store (issue #3627): the values a Command changed, which its audit
 * entry only names. A Command that writes a name or a custom field takes {@link accountValues}
 * before it writes and hands both sides to {@link recordAccountValueChange} after.
 *
 * The e-mail address is not kept, only named: an address the person has given up could belong to
 * somebody else by now. Creating an account writes no row, since the record holds the values.
 */

/** An account's stored values at one moment. */
export interface AccountValues {
  readonly fields: Readonly<Record<'firstName' | 'lastName', unknown>>;
  readonly customFieldValues: Readonly<Record<string, unknown>>;
}

/** A copy of what the store keeps values of, unaffected by what the Command writes next. */
export function accountValues(
  account: Pick<CustomerAccount, 'firstName' | 'lastName' | 'customFieldValues'>,
): AccountValues {
  return {
    fields: { firstName: account.firstName, lastName: account.lastName },
    customFieldValues: structuredClone(account.customFieldValues ?? {}),
  };
}

/**
 * Writes the row of one Command's change on the Command's own transaction and answers what its
 * audit entry carries: the row's id, or nothing when there is no value to keep.
 *
 * Inserted in SQL, not through the entity: the Command has already decided that this account is
 * written, and the write guard would judge the history row by the ambient scope once more.
 */
export async function recordAccountValueChange(
  em: EntityManager,
  customerAccountId: string,
  before: AccountValues,
  after: AccountValues,
): Promise<{ valueChangeId?: string }> {
  const fields = changedRecordValues(before.fields, after.fields);
  const custom = changedRecordValues(before.customFieldValues, after.customFieldValues);
  const hasCustom = Object.keys(custom.after).length > 0;
  if (Object.keys(fields.after).length === 0 && !hasCustom) return {};
  // command-coverage-ignore: runs only inside a customer-account Command's `run`, on the `em` the
  // bus handed it — the row commits with that Command's one audit entry, which points at it.
  const id = randomUUID();
  const side = (values: Record<string, unknown>, customFieldValues: Record<string, unknown>): string =>
    JSON.stringify({ ...values, ...(hasCustom ? { customFieldValues } : {}) } satisfies CustomerAccountValueState);
  await em.execute(
    `insert into "customer_account_value_changes" ("id", "customer_account_id", "before", "after", "at") values (?, ?, ?::jsonb, ?::jsonb, now())`,
    [id, customerAccountId, side(fields.before, custom.before), side(fields.after, custom.after)],
  );
  return { valueChangeId: id };
}

/**
 * Every value kept so far is from before the move the calling Command makes: a reader of limited
 * reach, who may see the account only where it is now, is not shown it any more.
 */
export async function markAccountValuesBeforeMove(em: EntityManager, customerAccountId: string): Promise<void> {
  // command-coverage-ignore: runs only inside the Commands that change the account's Organization,
  // on the bus's `em`; their entry is the move.
  await em.execute(
    `update "customer_account_value_changes" set "before_move" = true where "customer_account_id" = ? and not "before_move"`,
    [customerAccountId],
  );
}

/**
 * Deletes every row of an account and answers how many there were. In SQL, so no reader's filter
 * can leave a row behind.
 */
export async function deleteAccountValueChanges(em: EntityManager, customerAccountId: string): Promise<number> {
  // command-coverage-ignore: runs only inside `customer_account.anonymized`, on the bus's `em`.
  const rows = await em.execute<Array<{ id: string }>>(
    `delete from "customer_account_value_changes" where "customer_account_id" = ? returning "id"`,
    [customerAccountId],
  );
  return rows.length;
}

/** `customerAccountValueChangeReadPort`. */
export class CustomerAccountValueChangeReadService implements CustomerAccountValueChangeReadPort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async findForAccount(
    customerAccountId: string,
    ids: readonly string[],
    options: { readonly sinceLastMoveOnly: boolean },
  ): Promise<readonly CustomerAccountValueChangeRecord[]> {
    if (ids.length === 0) return [];
    const rows = await withSystemScope(
      "customer_accounts: an account's history, for an operator the account is in reach of",
      () =>
        this.emFactory().find(CustomerAccountValueChange, {
          customerAccountId,
          id: { $in: [...ids] },
          ...(options.sinceLastMoveOnly ? { beforeMove: false } : {}),
        }),
    );
    return rows.map(({ id, before, after }) => ({ id, before, after }));
  }
}
