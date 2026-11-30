import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { FormLayoutUndoResponse } from '@endora-commerce/contracts';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * One operator layout write that can be undone (`specs/193-admin-form-extensions/`
 * D-300.43, `contracts/operator-form-layout.md` §1): written by the same
 * Command as each `custom_fields.form_layout.set` or `.reset` that changed a
 * row, as `catalog_bulk_operations` holds a bulk edit's. Its `revertState` is
 * one record per changed row — `recordId` is the row's `id`, which survives
 * `rekey`; `before` and `after` are `{ fieldKey, version, content }`, or
 * `null` where there was no row — and is what `custom_fields.form_layout.undo`
 * restores. Nothing is reverted from the audit log, and nothing from a client.
 *
 * Platform-global (`@GlobalEntity`), like the rows it reverts, and kept with
 * no time limit: a few kilobytes per save of a configuration screen.
 */
@GlobalEntity()
@Entity({ tableName: 'custom_field_form_layout_operations' })
export class FormLayoutOperation {
  [OptionalProps]?: 'id' | 'requestedByAdminUserId' | 'undoStatus' | 'undoneAt' | 'undoOperationId' | 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'text' })
  @Index()
  formId!: string;

  /** `set` or `reset`. */
  @Property({ type: 'text' })
  action!: 'set' | 'reset';

  /** `FormLayoutRevertRecord[]` (`commands/form-layout-commands.ts`). */
  @Property({ type: 'json' })
  revertState!: unknown[];

  /** The admin who ran the `set` or `reset`; `null` for a system actor. */
  @Property({ type: 'uuid', nullable: true })
  requestedByAdminUserId: string | null = null;

  @Property({ type: 'text' })
  undoStatus: FormLayoutUndoResponse['undoStatus'] = 'none';

  @Property({ type: 'datetime', nullable: true })
  undoneAt: Date | null = null;

  /** Links the undo's own audited action, as `catalog_bulk_operations` does. */
  @Property({ type: 'uuid', nullable: true })
  undoOperationId: string | null = null;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();
}
