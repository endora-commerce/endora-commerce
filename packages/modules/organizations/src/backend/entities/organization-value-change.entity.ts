import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { OrgScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * What one write changed among an Organization's values, with the values
 * (issue #1031; `specs/conventions/audit-state.md` §3). The platform audit log
 * names the changed fields only (D-288, ruling O-2) and points here by
 * `valueChangeId`; the Organization's own history shows the values from here.
 *
 * A row is written in the transaction of the Command that made the change, by
 * `recordOrganizationValueChange`, and is read only by the id of an
 * Organization the route has already proved to be in the reader's reach. It is
 * never part of the audit export, a webhook or an event.
 *
 * **Kept as long as the audit entry that points at it.** The audit log is not
 * pruned today, so neither is this table.
 *
 * **What an erasure must cover.** The rows hold a person's data wherever the
 * Organization is that person's: anonymising a personal Organization deletes
 * them (`organization.anonymized`), and so does its conversion to a company
 * (`organization.convert_to_company`), which would otherwise carry the private
 * person's past values into the company's history. A company's rows follow its
 * record. No erasure of a company's record exists; one that is added deletes
 * these rows with it, a sole trader's included.
 */
@OrgScoped()
@Entity({ tableName: 'organization_value_changes' })
@Index({ name: 'organization_value_changes_organization_idx', properties: ['organizationId'] })
export class OrganizationValueChange {
  [OptionalProps]?: 'id' | 'at';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  organizationId!: string;

  /** The changed values as they were; only the keys that changed. */
  @Property({ type: 'json' })
  before!: OrganizationValueState;

  /** The changed values as they are after the write; the same keys. */
  @Property({ type: 'json' })
  after!: OrganizationValueState;

  @Property({ type: 'datetime' })
  at: Date = new Date();
}

/** The values one side of a row may hold. A long text or list is held as a `ShortenedHistoryValue`. */
export interface OrganizationValueState {
  name?: unknown;
  taxId?: unknown;
  vatStatus?: string;
  orderConfirmationEmails?: unknown;
  fulfilmentStrategy?: string | null;
  fulfilmentStrategyWarehouseOrder?: unknown;
  customFieldValues?: Record<string, unknown>;
}
