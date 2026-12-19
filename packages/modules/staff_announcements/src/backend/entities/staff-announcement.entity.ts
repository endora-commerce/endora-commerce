import { randomUUID } from 'node:crypto';
import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { StaffAnnouncementStatus } from '@endora-commerce/contracts';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * A staff announcement (`specs/212-staff-announcements/data-model.md` §1).
 *
 * Global, not tenant-scoped (research R-18): it is written by and to the
 * platform's administrators, who belong to no Organization. `draft` →
 * `published` → `withdrawn`; only a draft changes or is deleted, and `version`
 * is the optimistic-concurrency counter every write moves (R-14).
 */
@GlobalEntity()
@Entity({ tableName: 'staff_announcements' })
@Index({ properties: ['status', 'publishedAt'] })
@Index({ properties: ['createdAt', 'id'] })
export class StaffAnnouncement {
  [OptionalProps]?:
    | 'id'
    | 'title'
    | 'body'
    | 'status'
    | 'recipientCount'
    | 'publishedAt'
    | 'publishedByAdminUserId'
    | 'withdrawnAt'
    | 'withdrawnByAdminUserId'
    | 'version'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** Plain text, trimmed; empty only while a draft. */
  @Property({ type: 'string', length: 200 })
  title: string = '';

  /** Plain text, at most 20 000 characters; empty only while a draft. */
  @Property({ type: 'text' })
  body: string = '';

  @Property({ type: 'string', length: 16 })
  status: StaffAnnouncementStatus = 'draft';

  /** Set at creation from the setting when the request omits it (FR-012); locked after publish. */
  @Property({ type: 'boolean' })
  requiresAcknowledgement!: boolean;

  @Property({ type: 'uuid' })
  authorAdminUserId!: string;

  /** Set at publish; the list's denominator. */
  @Property({ type: 'integer', nullable: true })
  recipientCount?: number | null;

  @Property({ type: 'datetime', nullable: true })
  publishedAt?: Date | null;

  @Property({ type: 'uuid', nullable: true })
  publishedByAdminUserId?: string | null;

  @Property({ type: 'datetime', nullable: true })
  withdrawnAt?: Date | null;

  @Property({ type: 'uuid', nullable: true })
  withdrawnByAdminUserId?: string | null;

  @Property({ type: 'integer' })
  version: number = 1;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
