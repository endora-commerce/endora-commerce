import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/** The screen a view belongs to: the Tasks list and board, or *My Tasks* (issue #502). */
export type TaskViewScreen = 'tasks' | 'mine';

/**
 * A saved filter of the Tasks list or of *My Tasks* (research R-13), the
 * feature-147 model: an administrator's own row, optionally shared. Unique per
 * owner and screen on `lower(name)`, by an index the migration creates. A per-administrator row,
 * not tenant data.
 */
@GlobalEntity()
@Entity({ tableName: 'task_list_saved_views' })
export class TaskListSavedView {
  [OptionalProps]?: 'id' | 'screen' | 'shared' | 'filters' | 'sort' | 'visibleColumns' | 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  ownerAdminUserId!: string;

  /** A database check holds it to {@link TaskViewScreen}. */
  @Property({ type: 'string', length: 16 })
  screen: TaskViewScreen = 'tasks';

  @Property({ type: 'string', length: 160 })
  name!: string;

  @Property({ type: 'boolean' })
  shared: boolean = false;

  /** At most 8 KB (a database check). */
  @Property({ type: 'json' })
  filters: Record<string, unknown> = {};

  /** `{ field, dir }`; `null` ⇒ the list's default sort. */
  @Property({ type: 'json', nullable: true })
  sort?: { field: string; dir: 'asc' | 'desc' } | null;

  @Property({ type: 'json', nullable: true })
  visibleColumns?: string[] | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
