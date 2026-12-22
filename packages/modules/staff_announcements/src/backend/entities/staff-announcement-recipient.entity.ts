import { randomUUID } from 'node:crypto';
import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * One person an announcement was delivered to, fixed at publication, carrying
 * that person's read record (`data-model.md` §3, FR-003, FR-007, FR-008).
 *
 * Append-only from the users' side (FR-010): `first_read_at` and
 * `acknowledged_at` are set once; `inactive_at_withdrawal` by the withdraw
 * Command; the erasure Command nulls the personal columns and sets
 * `erased_at`. Nothing else updates or deletes a row.
 */
@GlobalEntity()
@Entity({ tableName: 'staff_announcement_recipients' })
@Index({ properties: ['adminUserId', 'createdAt'] })
@Index({ properties: ['announcementId'] })
export class StaffAnnouncementRecipient {
  [OptionalProps]?:
    | 'id'
    | 'roleIdAtPublication'
    | 'roleNameAtPublication'
    | 'firstReadAt'
    | 'acknowledgedAt'
    | 'inactiveAtWithdrawal'
    | 'erasedAt'
    | 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  announcementId!: string;

  /** The recipient; `null` only after erasure. */
  @Property({ type: 'uuid', nullable: true })
  adminUserId!: string | null;

  @Property({ type: 'uuid', nullable: true })
  roleIdAtPublication?: string | null;

  @Property({ type: 'string', length: 255, nullable: true })
  roleNameAtPublication?: string | null;

  @Property({ type: 'datetime', nullable: true })
  firstReadAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  acknowledgedAt?: Date | null;

  /** Whether the account was inactive or deleted when the announcement was withdrawn (R-9). */
  @Property({ type: 'boolean', nullable: true })
  inactiveAtWithdrawal?: boolean | null;

  @Property({ type: 'datetime', nullable: true })
  erasedAt?: Date | null;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();
}
