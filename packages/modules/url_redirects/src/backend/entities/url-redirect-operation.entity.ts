import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { UrlRedirectUndoConflict, UrlRedirectUndoStatus } from '@endora-commerce/contracts';
import type { RevertRecord } from '@endora-commerce/platform/commands';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'node:crypto';

/** How long a bulk delete stays undoable (research R-22 §2): the same 180 days as an import's undo. */
export const OPERATION_RETENTION_DAYS = 180;

/**
 * One bulk delete of rules (`specs/213-url-redirects/data-model.md` §5b; owner ruling OD-1,
 * research R-22): written by the same `url_redirect.bulk_update` Command that deletes the rules,
 * and read by `url_redirect.operation.undo` alone. Its `revertState` — one `RevertRecord` per
 * deleted rule, with the rule's telemetry and creation time beside its audit state — is never
 * answered by a route and never copied into an audit entry (`specs/conventions/audit-state.md` §4).
 *
 * Platform-global, like the rules it restores (research R-14).
 */
@GlobalEntity()
@Entity({ tableName: 'url_redirect_operations' })
export class UrlRedirectOperation {
  [OptionalProps]?: 'id' | 'kind' | 'requestedByAdminUserId' | 'restoredRuleIds' | 'undoStatus' | 'undoneAt' | 'undoOperationId' | 'lastConflicts' | 'createdAt';

  /** Also the `objectId` of the bulk delete's audit entry, and of its undo's. */
  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'string', length: 16 })
  kind: 'bulk_delete' = 'bulk_delete';

  /** Rules the delete removed (1 – 1 000). */
  @Property({ type: 'integer' })
  ruleCount!: number;

  @Property({ type: 'json' })
  revertState!: RevertRecord[];

  /** Who deleted; `null` for a system actor. The audit entry is authoritative. */
  @Property({ type: 'uuid', nullable: true })
  requestedByAdminUserId: string | null = null;

  /** Every rule id this operation has restored, in any call: a retry never brings one back twice. */
  @Property({ type: 'uuid[]' })
  restoredRuleIds: string[] = [];

  /** Over the whole operation, from `restoredRuleIds` against `ruleCount`. */
  @Property({ type: 'string', length: 20 })
  undoStatus: UrlRedirectUndoStatus = 'none';

  /** The last undo that restored at least one rule. */
  @Property({ type: 'datetime', nullable: true })
  undoneAt: Date | null = null;

  /** Links that undo's audited action, as the precedents do. */
  @Property({ type: 'uuid', nullable: true })
  undoOperationId: string | null = null;

  /** The last undo's conflicts; `null` before any undo and after a full one. */
  @Property({ type: 'json', nullable: true })
  lastConflicts: UrlRedirectUndoConflict[] | null = null;

  /** Created + {@link OPERATION_RETENTION_DAYS} days. */
  @Property({ type: 'datetime' })
  expiresAt!: Date;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();
}
