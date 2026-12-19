import { randomUUID } from 'node:crypto';
import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * One recipient selection of an announcement, as the author chose it
 * (`data-model.md` §2, FR-002, FR-002a). `kind` is `everyone` or `role` in v1
 * and carries no check constraint: a new kind is code, not schema.
 * `labelSnapshot` is the role's name, refreshed by the publish Command and then
 * frozen. Deleted with its (draft) announcement.
 */
@GlobalEntity()
@Entity({ tableName: 'staff_announcement_audience_entries' })
@Index({ properties: ['announcementId', 'position'] })
export class StaffAnnouncementAudienceEntry {
  [OptionalProps]?: 'id' | 'refId' | 'labelSnapshot';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  announcementId!: string;

  @Property({ type: 'string', length: 32 })
  kind!: string;

  /** The role id for `role`; `null` for `everyone`. */
  @Property({ type: 'uuid', nullable: true })
  refId?: string | null;

  @Property({ type: 'string', length: 255, nullable: true })
  labelSnapshot?: string | null;

  @Property({ type: 'smallint' })
  position!: number;
}
