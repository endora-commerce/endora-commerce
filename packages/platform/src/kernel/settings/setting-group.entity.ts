import {
  Collection,
  OptionalProps,
} from '@mikro-orm/core';
import {
  Entity,
  Index,
  ManyToMany,
  PrimaryKey,
  Property,
  Unique,
} from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '../../tenancy/org-scoped.decorator.js';
import { randomUUID } from 'crypto';
import { SalesChannel } from '../sales-channels/sales-channel.entity.js';

/**
 * SettingGroup — feature 004 / data-model.md.
 *
 * Logical section under which Settings are listed in Admin UI. The built-in
 * `general` group has `isSystemProtected = true` and is rejected by the
 * service layer when an operator tries to delete it.
 */
@GlobalEntity()
@Entity({ tableName: 'setting_groups' })
export class SettingGroup {
  [OptionalProps]?: 'id' | 'createdAt' | 'updatedAt' | 'isSystemProtected' | 'customName';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'string', length: 120 })
  @Unique()
  code!: string;

  @Property({ type: 'string', length: 200 })
  name!: string;

  /**
   * The name an operator gave a module's group (issue #3869), shown in place of `name` in every
   * language. `name` stays the declared one, which the boot reconcile writes; an operator's own
   * group is renamed in `name` and holds `null` here.
   */
  @Property({ type: 'string', length: 200, nullable: true, fieldName: 'custom_name' })
  customName: string | null = null;

  @Property({ type: 'boolean', fieldName: 'is_system_protected' })
  isSystemProtected: boolean = false;

  @Property({ type: 'string', length: 120, fieldName: 'owner_module' })
  @Index()
  ownerModule!: string;

  /**
   * Sales-channel scope. Empty collection ⇒ "applies to all sales channels"
   * (FR-004 / R-5). Backed by the `setting_group_sales_channels` join table.
   */
  @ManyToMany(() => SalesChannel, undefined, {
    pivotTable: 'setting_group_sales_channels',
    joinColumn: 'setting_group_id',
    inverseJoinColumn: 'sales_channel_id',
  })
  salesChannels = new Collection<SalesChannel>(this);

  @Property({ type: 'datetime', onCreate: () => new Date(), fieldName: 'created_at' })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date(), fieldName: 'updated_at' })
  updatedAt: Date = new Date();
}
