import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { CustomerAccountValueState } from '@endora-commerce/contracts';
import { CustomerScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * What one write changed among a customer account's values, with the values (issue #3627;
 * `specs/conventions/audit-state.md` §3): the first name, the last name and the custom fields. The
 * platform audit log names the changed fields only (D-288) and points here by `valueChangeId`. An
 * e-mail address and a block reason are never kept here.
 *
 * A row is written in the transaction of the Command that made the change, by
 * `recordAccountValueChange`. It is never part of the audit export, a webhook or an event.
 *
 * **Kept as long as the account.** Every row goes with the account's personal data in
 * `customer_account.anonymized`, and with the account's own row.
 */
@CustomerScoped()
@Entity({ tableName: 'customer_account_value_changes' })
@Index({ name: 'customer_account_value_changes_account_idx', properties: ['customerAccountId'] })
export class CustomerAccountValueChange {
  [OptionalProps]?: 'id' | 'beforeMove' | 'at';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  customerAccountId!: string;

  /** The changed values as they were; only the keys that changed. */
  @Property({ type: 'json' })
  before!: CustomerAccountValueState;

  /** The changed values as they are after the write; the same keys. */
  @Property({ type: 'json' })
  after!: CustomerAccountValueState;

  /** The account has changed its Organization since: a reader of limited reach is not shown the values. */
  @Property({ type: 'boolean' })
  beforeMove: boolean = false;

  @Property({ type: 'datetime' })
  at: Date = new Date();
}
