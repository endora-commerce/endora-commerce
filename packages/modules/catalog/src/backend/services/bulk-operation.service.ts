import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  BULK_OPERATION_TYPES,
  type AdminNotificationMessage,
  type AdminUserReadPort,
  type ProductScopeStatus,
  type BulkUpdateProductsRequest,
  type EmailMailerPort,
  type TranslationLanguage,
  isUuidShape,
  UUID_SHAPE_PATTERN,
} from '@endora-commerce/contracts';

import { effectiveState, messageLanguageOf } from '@endora-commerce/platform/kernel';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { AdminPermissionChecker } from '@endora-commerce/platform/kernel';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { applyUndo, type RevertRecord } from '@endora-commerce/platform/commands';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Product } from '../entities/product.entity.js';
import {
  predicateClause,
  requireVisibility,
  SYSTEM_PRODUCT_SCOPE,
  type AdminProductReadScope,
  type CatalogAdminProductVisibility,
} from './admin-product-visibility.js';
import type { CatalogEventBus } from './catalog-admin.service.js';
import {
  BulkOperation,
  type BulkOperationLogEntry,
  type BulkOperationPayload,
  type BulkOperationRevertRecord,
  type BulkOperationStatus,
} from '../entities/bulk-operation.entity.js';
import type {
  CatalogBulkUpdateService,
  BulkUpdateOutcome,
} from './catalog-bulk-update.service.js';
import { readScopedStatuses, restoreScopedStatus, type StatusScope } from './product-scopes.service.js';
import { withProductStatusHookData } from '../commands/product-status-hook-data.js';

/**
 * BulkOperationService — queued product bulk-edit.
 *
 * Owns the lifecycle of {@link BulkOperation} rows:
 *   - `create()` persists a `pending` row and enqueues it (via the injected
 *     `onEnqueued` producer) onto the durable BullMQ queue — it never
 *     inline-executes the job (Constitution Principle X).
 *   - `processById()` is the consumer entry point invoked by the BullMQ
 *     worker: it claims the row atomically (`pending → running`) and applies
 *     it through {@link CatalogBulkUpdateService} with live progress persisted
 *     on the row. The conditional claim makes it idempotent under BullMQ
 *     redelivery / retries and safe at N ≥ 2 worker instances.
 *   - `processPending()` drains every `pending` row in-process; it is kept for
 *     manual scripts / tests only — the deployed path is the queue worker.
 *   - On completion / failure the requester is notified twice: an
 *     in-app bell notification and an email.
 *   - `list()` / `get()` back the "Bulk actions" admin page.
 */

/**
 * The requester a caller writes when it resolved no admin. Only a `search_reindex`
 * operation may carry it (`plugin.ts`'s enqueuer); a product write is refused (S-L3).
 */
const NO_REQUESTER = '00000000-0000-0000-0000-000000000000';

/** Whether `id` names an admin at all — neither empty nor {@link NO_REQUESTER} (S-L3). */
function isKnownRequester(id: string | null | undefined): id is string {
  return typeof id === 'string' && id.length > 0 && id !== NO_REQUESTER;
}

/** Per-product outcomes are capped on the row so a huge run can't bloat it. */
const MAX_PERSISTED_RESULTS = 1000;

/** The bell entry a finished bulk operation writes for the admin who asked. */
export interface BulkNotificationInput {
  audience: 'admin_user';
  targetAdminUserId: string;
  kind: string;
  subjectType?: string | null;
  subjectId?: string | null;
  title: string;
  body?: string | null;
  linkPath?: string | null;
  /** `title`'s address in this module's bundle, resolved in the reader's language (issue #2580). */
  titleMessage?: AdminNotificationMessage | null;
  /** `body`'s address in this module's bundle, resolved in the reader's language (issue #2580). */
  bodyMessage?: AdminNotificationMessage | null;
}

/**
 * `admin_notifications`' port, as this module reaches it.
 *
 * Resolving it asks a gate, so it either records or throws — it cannot answer
 * "the operator switched the bell off", which is why the degrade lives in the
 * recorder below rather than here (D-61's rejected alternative).
 */
export interface BulkNotificationPort {
  record(input: BulkNotificationInput): Promise<unknown>;
}

/**
 * What this module actually holds — the degrade in the return type (D-60).
 *
 * `not-present` is the operator having switched `admin_notifications` off. It
 * is composed before the port is reached, so the `catch` around the write is
 * left with what a `catch` should be left with: a failed write.
 */
export type BulkNotificationOutcome = 'recorded' | 'not-present';

export interface BulkNotificationRecorder {
  record(input: BulkNotificationInput): Promise<BulkNotificationOutcome>;
}

/**
 * Wraps the gated port in the presence decision, so absence is *decided* rather
 * than caught (D-60; Constitution XVII).
 *
 * A function rather than an object literal at the composition site on purpose:
 * `check-port-catches.ts` follows the port **through the value**, and an object
 * literal is where that trail deliberately stops.
 */
export function presenceAwareBulkRecorder(
  adminNotifications: BulkNotificationPort,
): BulkNotificationRecorder {
  return {
    async record(input: BulkNotificationInput): Promise<BulkNotificationOutcome> {
      // First, and outside any `try`: a closed gate throws rather than
      // answering, so asking after the call is asking too late.
      if (!effectiveState.isPresent('admin_notifications')) return 'not-present';
      await adminNotifications.record(input);
      return 'recorded';
    },
  };
}

export interface CreateBulkOperationInput {
  requestedByAdminUserId: string;
  payload: BulkOperationPayload;
  type?: string;
}

export interface SerializedBulkOperation {
  id: string;
  type: string;
  status: BulkOperationStatus;
  requestedByAdminUserId: string;
  total: number;
  processed: number;
  succeeded: number;
  skipped: number;
  failed: number;
  touchedFields: string[];
  results: BulkUpdateOutcome[] | null;
  logs: BulkOperationLogEntry[] | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  reversible: boolean;
  undoStatus: 'none' | 'reverted' | 'partially_reverted';
  undoneAt: string | null;
}

export interface ListBulkOperationsInput {
  status?: BulkOperationStatus[];
  limit?: number;
  offset?: number;
}

export interface ListBulkOperationsResult {
  items: SerializedBulkOperation[];
  total: number;
}

/**
 * Runs a full Meilisearch reindex (the `search:reindex` CLI equivalent) and
 * reports how many documents landed. Wired from the composition root so the
 * catalog module stays decoupled from the search module's indexer.
 */
export type SearchReindexRunner = () => Promise<{
  /** Total documents pushed across every channel index. */
  documentCount: number;
}>;

export class BulkOperationService {
  /** Single-flight guard so overlapping sweep ticks don't double-process. */
  private draining = false;

  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly bulkUpdateService: CatalogBulkUpdateService,
    private readonly deps: {
      notificationService?: BulkNotificationRecorder;
      mailer?: EmailMailerPort;
      /**
       * Feature 075 — who requested the operation, read through `admin_users`'
       * port instead of `em.findOne(AdminUser, …)` against its table. Only the
       * e-mail address is used, to tell the requester their run finished.
       *
       * Optional in the shape, like the two above, because a composition that
       * neither notifies nor mails never reaches it.
       */
      adminUsers?: AdminUserReadPort;
      /**
       * Producer hook: hands the new operation's id to the durable queue.
       * Called once per `create()` with the persisted row's id. Failures are
       * swallowed by the caller — the `pending` row is the source of truth and
       * the worker's boot reconciliation re-enqueues anything left behind.
       */
      onEnqueued?: (operationId: string) => void | Promise<void>;
      /**
       * Runs a full Meilisearch reindex for `search_reindex` operations.
       * When omitted, such operations fail with a clear "not configured"
       * message rather than silently no-op'ing.
       */
      reindexRunner?: SearchReindexRunner;
      /**
       * Feature 163 (FR-082, research R30.3) — where an undo announces what it
       * reverted: `product.updated.v1` per product with the restored keys, and
       * `product.archived.v1` where it re-archives. Without it an undo restores
       * silently, as it did before.
       */
      events?: CatalogEventBus;
      /**
       * Feature 163, checkpoint F (S-3) — `admin_roles`' `permissionService`. A queued
       * operation runs acting for its requester; at worker start the requester must
       * still be an active administrator holding `catalog:write`, else it fails closed.
       * Absent only in compositions that queue nothing for an admin (some tests).
       */
      permissionChecker?: AdminPermissionChecker;
      /**
       * Spec 202 (FR-033, TM-1, TM-3 (2)) — `product_visibility_rules`' admin scope, presence-decided
       * by the wiring. A restricted caller sees, and may undo, only operations whose selection holds
       * no product hidden from them; a queued run resolves its requester's scope at execution.
       * Without it every scope is the system's.
       */
      visibility?: CatalogAdminProductVisibility;
      /**
       * Issue #2580 — `_i18n`'s `adminI18nService.translate`, bound to this module's
       * bundle: the completion e-mail is written in its requester's admin language.
       * Absent, the e-mail is English.
       */
      translate?: BulkOperationTranslate;
    } = {},
    /**
     * Feature 054 — when injected, product bulk edits capture per-product revert
     * state and expose an audited, conflict-aware undo (US2). Optional so bus-less
     * constructions (some tests) keep the pre-054 behavior.
     */
    private readonly commandBus?: CommandBus,
  ) {}

  async create(input: CreateBulkOperationInput): Promise<SerializedBulkOperation> {
    // command-coverage-ignore: catalog_bulk_operations row bookkeeping (queue
    // status / progress counters); the actual product mutations are audited by
    // the `product.bulk_update.item` Command (D-300.8), or by the Archive / Restore Commands for `fields.archived`.
    // The operation record itself is not a domain-audit target.
    const type = input.type ?? 'product_bulk_update';
    // Final security review S-L3 — a product write runs acting for its requester
    // (S-W2) and is re-checked against them at worker start (S-3); with no known
    // requester neither can answer, and the run would execute as the system. So it
    // is refused here, before a row exists. `search_reindex` is exempt by design: it
    // writes no product (it rebuilds the search indexes from catalog's own rows), and
    // it is enqueued by the attribute `searchable` flip, which may have no admin
    // behind it (`plugin.ts`).
    if (type !== BULK_OPERATION_TYPES.SEARCH_REINDEX && !isKnownRequester(input.requestedByAdminUserId)) {
      throw new Error('A product bulk operation needs a known requester; none was resolved for this request.');
    }
    const em = this.emFactory();
    const op = new BulkOperation();
    op.type = type;
    op.status = 'pending';
    op.requestedByAdminUserId = input.requestedByAdminUserId;
    op.total = input.payload.productIds.length;
    op.payload = input.payload;
    op.logs = [
      op.type === BULK_OPERATION_TYPES.SEARCH_REINDEX
        ? logEntry('info', 'bulkOperations.log.reindexQueued')
        : logEntry('info', 'bulkOperations.log.queued', { total: op.total }),
    ];
    await em.persist(op).flush();
    // Producer side (Principle X): enqueue and return. Never block the HTTP
    // response on actual processing. Enqueue errors are non-fatal — the row
    // stays `pending` and the worker's boot reconciliation re-enqueues it.
    try {
      await this.deps.onEnqueued?.(op.id);
    } catch {
      /* enqueue is best-effort; reconciliation is the safety net */
    }
    return serialize(op);
  }

  /**
   * Consumer entry point invoked by the BullMQ worker for one queued
   * operation. Atomically claims the row (`pending → running`); if the claim
   * affects no row the operation was already taken or finished, so this is a
   * no-op — making the handler idempotent under redelivery/retries and safe at
   * N ≥ 2 worker instances.
   */
  async processById(operationId: string): Promise<void> {
    // command-coverage-ignore: catalog_bulk_operations row bookkeeping (queue
    // status / progress counters); the actual product mutations are audited by
    // the `product.bulk_update.item` Command (D-300.8), or by the Archive / Restore Commands for `fields.archived`.
    // The operation record itself is not a domain-audit target.
    const em = this.emFactory();
    const affected = await em.nativeUpdate(
      BulkOperation,
      { id: operationId, status: 'pending' },
      { status: 'running', startedAt: new Date() },
    );
    if (affected === 0) return;
    await this.processOne(operationId);
  }

  /**
   * Ids of every operation still `pending`. Used by the worker at boot to
   * re-enqueue rows that were created while no producer/queue was reachable
   * (e.g. an enqueue failure, or a row predating this deployment).
   */
  async findPendingIds(): Promise<string[]> {
    const em = this.emFactory();
    const rows = await em.find(
      BulkOperation,
      { status: 'pending' },
      { fields: ['id'], orderBy: { createdAt: 'asc' } },
    );
    return rows.map((r) => r.id);
  }

  async list(scope: AdminProductReadScope, input: ListBulkOperationsInput = {}): Promise<ListBulkOperationsResult> {
    const em = this.emFactory();
    const where = input.status && input.status.length > 0 ? { status: { $in: input.status } } : {};
    const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
    const offset = Math.max(input.offset ?? 0, 0);
    const clean = this.#selectionWithoutHidden(scope, '"o"');
    if (clean) {
      // Spec 202 (TM-1) — filtered in the statement that pages, so `total` counts what is shown.
      const statuses = input.status && input.status.length > 0 ? input.status : null;
      const filter = `${clean.sql}${statuses ? ' and "o"."status" = any(?::text[])' : ''}`;
      const params = [...clean.params, ...(statuses ? [`{${statuses.join(',')}}`] : [])];
      const [counted] = await em.execute<Array<{ n: number }>>(
        `select count(*)::int as "n" from "catalog_bulk_operations" "o" where ${filter}`,
        params,
      );
      const ids = await em.execute<Array<{ id: string }>>(
        `select "o"."id" from "catalog_bulk_operations" "o" where ${filter}
          order by "o"."created_at" desc, "o"."id" desc limit ? offset ?`,
        [...params, limit, offset],
      );
      const found = ids.length === 0 ? [] : await em.find(BulkOperation, { id: { $in: ids.map((r) => r.id) } });
      const byId = new Map(found.map((op) => [op.id, op]));
      const items = ids.map((r) => byId.get(r.id)).filter((op): op is BulkOperation => op !== undefined);
      return { items: items.map(serialize), total: counted!.n };
    }
    const [rows, total] = await em.findAndCount(BulkOperation, where, {
      orderBy: { createdAt: 'desc', id: 'desc' },
      limit,
      offset,
    });
    return { items: rows.map(serialize), total };
  }

  async get(scope: AdminProductReadScope, id: string): Promise<SerializedBulkOperation | null> {
    const em = this.emFactory();
    if (!isUuidShape(id)) return null;
    const op = await em.findOne(BulkOperation, { id });
    if (!op || (await this.#touchesHidden(scope, id))) return null;
    return serialize(op);
  }

  /**
   * Spec 202 (TM-1) — a clause over the operation alias that holds when its selection names no
   * product hidden from `scope`; `null` for a scope that narrows nothing. A missing id in the
   * selection hides nothing; for a `deny` scope every existing product is hidden. A deleted row the
   * rules hide is hidden too (FR-088): the undo writes a product row whether deleted or not. A
   * selection id is matched lower-cased: the payload keeps the spelling it was queued with, and
   * the database reads a UUID in either case. The join compares `uuid` to `uuid`, so each selection
   * id is one primary-key lookup: a cast of `"p"."id"` to text would scan `products` once per
   * element, for every operation row the count and the page evaluate. An element that is not
   * UUID-shaped joins nothing (and, unguarded, would fail the cast).
   */
  #selectionWithoutHidden(scope: AdminProductReadScope, alias: '"o"'): { sql: string; params: unknown[] } | null {
    const visibility = requireVisibility(this.deps.visibility, scope);
    if (!visibility) return null;
    const clause = predicateClause(visibility.productPredicate(scope, { productId: '"p"."id"' }));
    if (clause === null) return null;
    return {
      sql: `not exists (
        select 1 from jsonb_array_elements_text(coalesce(${alias}."payload"->'productIds', '[]'::jsonb)) as "x"("pid")
          join "products" "p" on "p"."id" = case when "x"."pid" ~ '^${UUID_SHAPE_PATTERN}$' then lower("x"."pid")::uuid end
        ${clause === false ? '' : ` where not coalesce((${clause.sql}), false)`})`,
      params: clause === false ? [] : clause.params,
    };
  }

  /** Whether the operation's selection names a product hidden from `scope`. */
  async #touchesHidden(scope: AdminProductReadScope, operationId: string): Promise<boolean> {
    const clean = this.#selectionWithoutHidden(scope, '"o"');
    if (!clean) return false;
    const rows = await this.emFactory().execute<Array<{ id: string }>>(
      `select "o"."id" from "catalog_bulk_operations" "o" where "o"."id" = ? and ${clean.sql}`,
      [operationId, ...clean.params],
    );
    return rows.length === 0;
  }

  /**
   * Drain every `pending` operation. Safe to call repeatedly and
   * concurrently — the single-flight guard ensures one drain at a time.
   */
  async processPending(): Promise<{ processed: number }> {
    if (this.draining) return { processed: 0 };
    this.draining = true;
    let processed = 0;
    try {
      for (;;) {
        const next = await this.claimNextPending();
        if (!next) break;
        await this.processOne(next);
        processed += 1;
      }
    } finally {
      this.draining = false;
    }
    return { processed };
  }

  /**
   * Atomically flip the oldest `pending` row to `running` and return its
   * id. The conditional UPDATE means even if two drains race past the
   * in-process guard (e.g. across worker restarts) only one wins a row.
   */
  private async claimNextPending(): Promise<string | null> {
    // command-coverage-ignore: catalog_bulk_operations row bookkeeping (queue
    // status / progress counters); the actual product mutations are audited by
    // the `product.bulk_update.item` Command (D-300.8), or by the Archive / Restore Commands for `fields.archived`.
    // The operation record itself is not a domain-audit target.
    const em = this.emFactory();
    const candidate = await em.findOne(
      BulkOperation,
      { status: 'pending' },
      { orderBy: { createdAt: 'asc' } },
    );
    if (!candidate) return null;
    const affected = await em.nativeUpdate(
      BulkOperation,
      { id: candidate.id, status: 'pending' },
      { status: 'running', startedAt: new Date() },
    );
    if (affected === 0) {
      // Lost the race — try again on the next loop iteration.
      return this.claimNextPending();
    }
    return candidate.id;
  }

  private async processOne(id: string): Promise<void> {
    // command-coverage-ignore: catalog_bulk_operations row bookkeeping (queue
    // status / progress counters); the actual product mutations are audited by
    // the `product.bulk_update.item` Command (D-300.8), or by the Archive / Restore Commands for `fields.archived`.
    // The operation record itself is not a domain-audit target.
    const em = this.emFactory();
    if (!isUuidShape(id)) return;
    const op = await em.findOne(BulkOperation, { id });
    if (!op) return;

    const logs: BulkOperationLogEntry[] = Array.isArray(op.logs) ? [...op.logs] : [];
    logs.push(logEntry('info', 'bulkOperations.log.started', { total: op.total }));

    if (op.type === BULK_OPERATION_TYPES.SEARCH_REINDEX) {
      await this.processReindex(op, logs);
      return;
    }

    const req: BulkUpdateProductsRequest = {
      productIds: op.payload.productIds,
      fields: op.payload.fields,
    } as BulkUpdateProductsRequest;

    // Feature 054 (US2) — capture per-product before-state for undo, but only
    // when the edit touches revertible direct columns (never the category
    // bridge). Read BEFORE the mutation so the snapshot is the true pre-state.
    const revertKeys = this.commandBus ? revertibleFieldKeys(op.payload.fields) : null;
    const statusScope = statusScopeOf(op.payload);
    const beforeByProduct =
      revertKeys && revertKeys.length > 0
        ? await this.#snapshotProductFields(em, op.payload.productIds, revertKeys, statusScope)
        : null;

    try {
      // Feature 163 (S-W2) — every per-product Command (Archive / Restore, a scope
      // write), and the run's summary (issue #2474), runs acting for the admin who
      // queued the operation, so its audit row
      // names them as the inline path's does; the id is the one the route recorded
      // server-side at `create()`. A run with no known requester never gets here: the
      // re-check below fails it (S-L3).
      await this.#assertRequesterMayWrite(op.requestedByAdminUserId);
      // Spec 202 (TM-3 (2)) — the requester's scope as of now, never the one they had when queuing;
      // the bulk update re-checks each product against it at its write.
      const scope = this.deps.visibility ? await this.deps.visibility.scopeFor(op.requestedByAdminUserId) : SYSTEM_PRODUCT_SCOPE;
      const result = await withSystemScopeActingFor(op.requestedByAdminUserId, `catalog bulk operation ${id} for its requester`, () => this.bulkUpdateService.bulkUpdate(
        scope,
        req,
        {
          skipBatchLimit: true,
          onProgress: async (p) => {
            await em.nativeUpdate(
              BulkOperation,
              { id },
              {
                processed: p.processed,
                succeeded: p.succeeded,
                skipped: p.skipped,
                failed: p.failed,
              },
            );
          },
        },
      ));

      logs.push(
        logEntry('info', 'bulkOperations.log.finished', {
          succeeded: result.summary.succeeded,
          skipped: result.summary.skipped,
          failed: result.summary.failed,
          total: result.summary.total,
        }),
      );
      if (result.summary.failed > 0) {
        logs.push(
          logEntry('warn', 'bulkOperations.log.itemsFailed', { failed: result.summary.failed }),
        );
      }
      // Build revert state from the products that actually succeeded, reading
      // their post-state so undo can detect later changes (research §R5).
      let revertState: BulkOperationRevertRecord[] | null = null;
      if (revertKeys && revertKeys.length > 0 && beforeByProduct) {
        const succeededIds = result.results
          .filter((r) => r.status === 'succeeded')
          .map((r) => r.productId)
          .filter((pid) => beforeByProduct.has(pid));
        const afterByProduct = await this.#snapshotProductFields(em, succeededIds, revertKeys, statusScope);
        revertState = succeededIds.map((pid) => ({
          recordId: pid,
          before: beforeByProduct.get(pid)!,
          after: afterByProduct.get(pid) ?? {},
        }));
      }

      await em.nativeUpdate(
        BulkOperation,
        { id },
        {
          status: 'completed',
          processed: result.summary.total,
          succeeded: result.summary.succeeded,
          skipped: result.summary.skipped,
          failed: result.summary.failed,
          results: result.results.slice(0, MAX_PERSISTED_RESULTS),
          logs,
          finishedAt: new Date(),
          ...(revertState && revertState.length > 0
            ? { reversible: true, revertState }
            : {}),
        },
      );
      await this.notify(op, 'completed', result.summary);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logs.push(logEntry('error', 'bulkOperations.log.failed', { message }));
      await em.nativeUpdate(
        BulkOperation,
        { id },
        { status: 'failed', error: message, logs, finishedAt: new Date() },
      );
      await this.notify(op, 'failed', null, message);
    }
  }

  /**
   * Runs a `search_reindex` operation: a full Meilisearch reindex (the
   * `search:reindex` CLI equivalent). Counts every reindexed document as
   * both processed and succeeded; failure surfaces on the row + notifications.
   */
  private async processReindex(
    op: BulkOperation,
    logs: BulkOperationLogEntry[] = [],
  ): Promise<void> {
    // command-coverage-ignore: catalog_bulk_operations row bookkeeping (queue
    // status / progress counters); the actual product mutations are audited by
    // the `product.bulk_update.item` Command (D-300.8), or by the Archive / Restore Commands for `fields.archived`.
    // The operation record itself is not a domain-audit target.
    const em = this.emFactory();
    if (!this.deps.reindexRunner) {
      const message = 'Search reindex handler is not configured.';
      logs.push(logEntry('error', 'bulkOperations.log.failed', { message }));
      await em.nativeUpdate(
        BulkOperation,
        { id: op.id },
        { status: 'failed', error: message, logs, finishedAt: new Date() },
      );
      await this.notify(op, 'failed', null, message);
      return;
    }
    try {
      const { documentCount } = await this.deps.reindexRunner();
      logs.push(
        logEntry('info', 'bulkOperations.log.reindexed', { documentCount }),
      );
      await em.nativeUpdate(
        BulkOperation,
        { id: op.id },
        {
          status: 'completed',
          total: documentCount,
          processed: documentCount,
          succeeded: documentCount,
          skipped: 0,
          failed: 0,
          logs,
          finishedAt: new Date(),
        },
      );
      await this.notify(op, 'completed', {
        succeeded: documentCount,
        skipped: 0,
        failed: 0,
        total: documentCount,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logs.push(logEntry('error', 'bulkOperations.log.failed', { message }));
      await em.nativeUpdate(
        BulkOperation,
        { id: op.id },
        { status: 'failed', error: message, logs, finishedAt: new Date() },
      );
      await this.notify(op, 'failed', null, message);
    }
  }

  /**
   * Checkpoint F (S-3) — the requester recorded at `create()` may have been
   * deactivated or lost `catalog:write` while the operation waited in the queue.
   * Throws (the caller marks the operation failed) unless they are still allowed; a
   * permission check that cannot answer throws too.
   *
   * Final security review S-L3 — a run nobody is recorded as requesting (an empty id
   * or the all-zero sentinel, which `create()` now refuses but a row queued before
   * that may still carry) fails here too, with or without a checker: it used to run
   * as the system. A composition with no checker wired (some tests) skips only the
   * permission half; production composes `admin_roles`' `permissionService`.
   */
  async #assertRequesterMayWrite(requesterId: string | null): Promise<void> {
    if (!isKnownRequester(requesterId)) {
      throw new Error('This operation records no known requester, so it cannot run on anybody’s authority.');
    }
    const checker = this.deps.permissionChecker;
    if (!checker) return;
    const allowed =
      (await checker.isActiveAdministrator(requesterId)) &&
      (await checker.hasPermission(requesterId, 'catalog:write'));
    if (!allowed) {
      throw new Error(
        'The administrator who queued this operation is no longer active or no longer holds catalog:write.',
      );
    }
  }

  private async notify(
    op: BulkOperation,
    status: 'completed' | 'failed',
    summary: { succeeded: number; skipped: number; failed: number; total: number } | null,
    error?: string,
  ): Promise<void> {
    const admin = await this.deps.adminUsers?.findById(op.requestedByAdminUserId);

    const succeeded = summary?.succeeded ?? 0;
    const total = summary?.total ?? op.total;
    const kind = op.type === BULK_OPERATION_TYPES.SEARCH_REINDEX ? 'reindex' : 'edit';
    // A completed run is told in figures; a failed one by its error detail, which
    // is third-party text and passes through as written (`module-i18n.md`).
    const params: Record<string, string | number> =
      status === 'completed'
        ? { succeeded, total, skipped: summary?.skipped ?? 0, failed: summary?.failed ?? 0 }
        : { total: op.total, error: error ?? BULK_NOTICE_ENGLISH['bulkOperations.notification.unknownError'] };
    const titleKey = `bulkOperations.notification.${kind}.${status}.title` as const;
    const bodyKey = `bulkOperations.notification.${kind}.${status}.body` as const;
    const title = fillNotice(BULK_NOTICE_ENGLISH[titleKey], params);
    const body = fillNotice(BULK_NOTICE_ENGLISH[bodyKey], params);

    try {
      // The outcome is read rather than discarded: `not-present` is the
      // operator having switched `admin_notifications` off, which is their
      // choice and not a failure, and it used to be indistinguishable from a
      // failed write inside this `catch` (D-60).
      await this.deps.notificationService?.record({
        audience: 'admin_user',
        targetAdminUserId: op.requestedByAdminUserId,
        kind: `catalog.bulk_operation.${status}`,
        subjectType: 'bulk_operation',
        subjectId: op.id,
        title,
        body,
        // The bell is read later, by its reader in a language of their own, so it
        // carries the address of each sentence beside the English one (#2580).
        titleMessage: { scope: 'catalog', key: titleKey, params },
        bodyMessage: { scope: 'catalog', key: bodyKey, params },
        linkPath: '/catalog/bulk-operations',
      });
    } catch (err) {
      // Narrow, and correct: the bell is written when the operation has already
      // finished and its row carries the outcome, so a failed write must not
      // fail a job whose work is done. Presence is decided by the recorder
      // before the port is reached, so what is left here is a failed write.
      rethrowIfModuleDisabled(err);
      /* notification is best-effort */
    }

    if (this.deps.mailer && admin?.email) {
      try {
        // The e-mail has one reader, whose language is known: the requester's saved
        // admin language, English when none is saved or it is not enabled (#2580).
        const language = messageLanguageOf(admin.preferredLanguage);
        const prose = (key: BulkNoticeKey, values?: Record<string, string | number>): Promise<string> =>
          bulkNoticeProse(this.deps.translate, key, language, values);
        const mailParams =
          status === 'failed' && error === undefined
            ? { ...params, error: await prose('bulkOperations.notification.unknownError') }
            : params;
        const subject = await prose(titleKey, mailParams);
        const text = `${await prose(bodyKey, mailParams)}\n\n${await prose('bulkOperations.notification.email.footer')}`;
        const outcome = await this.deps.mailer.send({
          messageId: `bulk-op-${op.id}-${status}`,
          to: admin.email,
          subject,
          text,
          kind: `catalog.bulk_operation.${status}`,
          meta: { bulkOperationId: op.id, status },
        });
        // Only the transport's refusal is named here. `logged` (issue #186) is the
        // console driver saying no mail server is configured: it has already
        // written the message to the log itself, and the delivery record says so.
        if (outcome.status === 'suppressed') {
          // The products are already written; this only tells the operator it
          // finished. Named rather than silent, and durable in D-59's record.
          console.warn('[catalog] the bulk-operation e-mail was not sent', {
            bulkOperationId: op.id,
            reason: outcome.reason,
          });
        }
      } catch {
        /* email is best-effort */
      }
    }
  }

  // ---- Feature 054 (US2) — undo -----------------------------------------

  /**
   * Undo a reversible bulk edit: restore every affected product whose current
   * state still matches the operation's captured after-state; refuse (report,
   * never clobber) any product changed since. Runs as an audited `bulk.undo`
   * Command and is idempotent-safe on re-invocation (FR-006/FR-007/FR-014).
   */
  async undo(scope: AdminProductReadScope, operationId: string): Promise<UndoOutcome> {
    const em = this.emFactory();
    if (!isUuidShape(operationId)) return { ok: false, code: 'NOT_FOUND' };
    const op = await em.findOne(BulkOperation, { id: operationId });
    if (!op) return { ok: false, code: 'NOT_FOUND' };
    // Spec 202 (FR-033, TM-1) — an operation that affected a product hidden from the caller is,
    // to them, an operation that does not exist.
    if (await this.#touchesHidden(scope, operationId)) return { ok: false, code: 'NOT_FOUND' };
    // Issue #501 — an operation still in flight is its own refusal, not "cannot be undone":
    // the admin hides Undo until completion, and the API says why when it is reached anyway.
    if (op.status === 'pending' || op.status === 'running') return { ok: false, code: 'RUNNING' };
    if (op.status !== 'completed' || !isReversible(op) || !op.revertState || op.revertState.length === 0) {
      return { ok: false, code: 'NOT_REVERSIBLE' };
    }
    if (op.undoStatus === 'reverted') return { ok: false, code: 'ALREADY_REVERTED' };
    if (!this.commandBus) return { ok: false, code: 'NOT_REVERSIBLE' };
    const records: RevertRecord[] = op.revertState.map((r) => ({
      recordId: r.recordId,
      before: r.before,
      after: r.after,
    }));
    const restored: RestoredProduct[] = [];
    const outcome = await this.commandBus.run(
      // Spec 202 T049 — hookable (`CATALOG_HOOKABLE_ACTIONS.productBulkUpdateUndo`).
      withProductStatusHookData(
        this.#undoCommand(operationId, records, restored, statusScopeOf(op.payload)),
        records.map((r) => r.recordId),
      ),
    );
    // After commit only: `commandBus.run` has resolved, so the restores are saved.
    // The undo emits for every reverted field — a status or visibility undo used to
    // leave search, feeds and webhooks stale until the next write — and in one
    // event scope, dispatched in order and waited for (R30.3).
    const events = this.deps.events;
    if (events && restored.length > 0) {
      await events.run(async () => {
        for (const product of restored) {
          events.emit('product.updated.v1', {
            eventId: randomUUID(),
            occurredAt: new Date().toISOString(),
            productId: product.productId,
            changedFields: product.changedFields,
          });
          if (product.rearchived) {
            events.emit('product.archived.v1', {
              eventId: randomUUID(),
              occurredAt: new Date().toISOString(),
              productId: product.productId,
            });
          }
        }
      });
    }
    return outcome;
  }

  #undoCommand(
    operationId: string,
    records: readonly RevertRecord[],
    /** Written by `restore`: every product the undo wrote, for the after-commit announcements. */
    restored: RestoredProduct[],
    /** Feature 163 (FR-052) — the scope a bulk scoped-status edit wrote, when it was one. */
    statusScope: StatusScope | null,
  ): Command<UndoOutcome> {
    return {
      action: 'product.bulk_update.undo',
      objectType: 'bulk_operation',
      objectId: operationId,
      run: async ({ em }) => {
        const op = await em.findOne(BulkOperation, { id: operationId });
        if (!op || op.undoStatus === 'reverted') {
          return {
            result: { ok: true, reverted: [], conflicts: [], undoStatus: 'reverted' as const },
            skipAudit: true,
          };
        }
        const res = await applyUndo(em, records, {
          readCurrent: async (tem, rec) => {
            const p = await tem.findOne(Product, { id: rec.recordId });
            if (!p) return null;
            const keys = Object.keys(rec.after);
            const current = pickProductFields(p, keys.filter((k) => k !== SCOPED_STATUS_KEY));
            if (keys.includes(SCOPED_STATUS_KEY) && statusScope) {
              const statuses = await readScopedStatuses(tem, [p.id], statusScope);
              current[SCOPED_STATUS_KEY] = statuses.get(p.id) ?? null;
            }
            return current;
          },
          restore: async (tem, rec) => {
            const p = await tem.findOne(Product, { id: rec.recordId });
            if (!p) return;
            const wasArchived = (p.archivedAt ?? null) !== null;
            // Feature 163 (FR-052) — a scope's status is a scope row, not a product
            // column: put the row back, then the product columns.
            const { [SCOPED_STATUS_KEY]: scopedStatus, ...columns } = rec.before;
            if (SCOPED_STATUS_KEY in rec.before && statusScope) {
              await restoreScopedStatus(tem, p.id, statusScope, (scopedStatus ?? null) as ProductScopeStatus | null);
            }
            // The revert record is JSON: a captured `archivedAt` is an ISO string,
            // which the column takes back as the instant it names.
            const before =
              typeof columns['archivedAt'] === 'string'
                ? { ...columns, archivedAt: new Date(columns['archivedAt']) }
                : columns;
            if (Object.keys(before).length > 0) {
              tem.assign(p, before);
              tem.persist(p);
            }
            restored.push({
              productId: p.id,
              changedFields: Object.keys(rec.before),
              rearchived: 'archivedAt' in rec.before && !wasArchived && rec.before['archivedAt'] != null,
            });
          },
        });
        op.undoStatus = res.undoStatus === 'reverted' ? 'reverted' : 'partially_reverted';
        op.undoneAt = new Date();
        op.undoOperationId = randomUUID();
        em.persist(op);
        return {
          result: { ok: true, ...res },
          after: { reverted: res.reverted.length, conflicts: res.conflicts.length },
        };
      },
    };
  }

  /**
   * Read `productIds` and pick each product's values for `keys`; `scopedStatus` is the
   * stored status at the edit's scope (`null` = inherit), read from the scope rows.
   */
  async #snapshotProductFields(
    em: EntityManager,
    productIds: readonly string[],
    allKeys: readonly string[],
    statusScope: StatusScope | null,
  ): Promise<Map<string, Record<string, unknown>>> {
    const out = new Map<string, Record<string, unknown>>();
    if (productIds.length === 0) return out;
    const keys = allKeys.filter((k) => k !== SCOPED_STATUS_KEY);
    const statuses =
      allKeys.includes(SCOPED_STATUS_KEY) && statusScope
        ? await readScopedStatuses(em, productIds, statusScope)
        : null;
    // `refresh`: the after-state is read on the em that already holds the
    // before-state, and MikroORM's merge never lets a fresh `null` replace a loaded
    // non-null value — a bulk Restore's after-state read back the stale
    // `archivedAt`, so its undo saw every product as changed since (ci-pg, 163 Q).
    const products = await em.find(Product, { id: { $in: [...productIds] } }, { refresh: true });
    for (const p of products) {
      const picked = pickProductFields(p, keys);
      if (statuses) picked[SCOPED_STATUS_KEY] = statuses.get(p.id) ?? null;
      out.set(p.id, picked);
    }
    return out;
  }
}

/** A product an undo restored: what it announces once the undo has committed. */
interface RestoredProduct {
  productId: string;
  changedFields: string[];
  /** Whether the undo moved `archivedAt` from null to set (it re-archived the product). */
  rearchived: boolean;
}

/** Undo result surfaced to the route (mapped to 200/404/409). */
export type UndoOutcome =
  | { ok: true; reverted: string[]; conflicts: { recordId: string; reason: string }[]; undoStatus: 'reverted' | 'partially_reverted' | 'none' }
  | { ok: false; code: 'NOT_FOUND' | 'RUNNING' | 'NOT_REVERSIBLE' | 'ALREADY_REVERTED' };

/**
 * Field keys of a bulk edit that can be undone by restoring direct product
 * columns. Returns `[]` (⇒ not reversible) when the edit is empty or touches a
 * non-revertible field (the category and channel bridges) — all-or-nothing, never partial.
 *
 * Feature 163 (R30.3) — `archived` (bulk Archive / Restore) is the `archivedAt`
 * column; a `status` edit is the status alone, since a status write no longer
 * touches `archivedAt` (FR-010).
 */
const NON_REVERTIBLE_BULK_FIELDS: ReadonlySet<string> = new Set(['categories', 'salesChannels'] satisfies (keyof BulkUpdateProductsRequest['fields'])[]);
const BULK_FIELD_COLUMN: Readonly<Record<string, string>> = { archived: 'archivedAt' };
function revertibleFieldKeys(fields: Record<string, unknown>): string[] {
  const keys = Object.keys(fields);
  if (keys.length === 0) return [];
  if (keys.some((k) => NON_REVERTIBLE_BULK_FIELDS.has(k))) return [];
  return [...new Set(keys.map((k) => BULK_FIELD_COLUMN[k] ?? k))];
}

/**
 * Whether an undo can put the whole edit back. Read from the edit as well as from the stored flag:
 * an edit of categories or sales channels was stored as reversible before issue #3353.
 */
function isReversible(op: BulkOperation): boolean {
  return op.reversible && revertibleFieldKeys((op.payload.fields ?? {}) as Record<string, unknown>).length > 0;
}

/** The revert-record key of a bulk scoped-status edit (FR-052): the status at its one scope. */
const SCOPED_STATUS_KEY = 'scopedStatus';

/** The scope a bulk scoped-status edit wrote, or `null` for any other edit. */
function statusScopeOf(payload: BulkOperationPayload): StatusScope | null {
  const field = (payload.fields as Record<string, unknown> | undefined)?.[SCOPED_STATUS_KEY] as
    | { channelId: string; languageCode: string | null }
    | undefined;
  return field ? { channelId: field.channelId, languageCode: field.languageCode } : null;
}

/**
 * Issue #2580 — what a finished bulk operation tells its requester, in the bell and
 * in an e-mail. The bell is read later in its reader's own language, so it stores
 * each sentence's key and params beside this English; the e-mail is written in the
 * requester's admin language. The English is `i18n/en.json`'s, held equal to it by
 * `bulk-operation-notify.test.ts`, and is the last tier when the bundle cannot answer.
 *
 * Counts are large here — the queue takes only selections over the inline limit — and
 * the Polish wording says each one as a figure after a label, so one sentence holds
 * for every count and the bell, which resolves no plural group, can draw it.
 */
const BULK_NOTICE_ENGLISH = {
  'bulkOperations.notification.reindex.completed.title': 'Search reindex finished — {total} documents indexed',
  'bulkOperations.notification.reindex.completed.body': 'The search index was rebuilt: {total} documents indexed.',
  'bulkOperations.notification.reindex.failed.title': 'Search reindex failed',
  'bulkOperations.notification.reindex.failed.body': 'The search reindex could not be completed: {error}.',
  'bulkOperations.notification.edit.completed.title': 'Bulk edit finished — {succeeded}/{total} updated',
  'bulkOperations.notification.edit.completed.body':
    '{total} products processed: {succeeded} succeeded, {skipped} skipped, {failed} failed.',
  'bulkOperations.notification.edit.failed.title': 'Bulk edit failed',
  'bulkOperations.notification.edit.failed.body': 'The bulk edit of {total} products could not be completed: {error}.',
  'bulkOperations.notification.email.footer': 'View the bulk actions page in the admin panel for details.',
  'bulkOperations.notification.unknownError': 'unknown error',
} as const;

type BulkNoticeKey = keyof typeof BULK_NOTICE_ENGLISH;

/**
 * `_i18n`'s `adminI18nService.translate`, bound to this module's bundle. It answers
 * `catalog.<key>` for a key no bundle carries.
 */
export type BulkOperationTranslate = (
  key: string,
  language: TranslationLanguage,
  params?: Record<string, string | number>,
) => Promise<string>;

/** One notice sentence in `language`, English when the bundle cannot answer. */
async function bulkNoticeProse(
  translate: BulkOperationTranslate | undefined,
  key: BulkNoticeKey,
  language: TranslationLanguage,
  params?: Record<string, string | number>,
): Promise<string> {
  if (translate) {
    try {
      const text = await translate(key, language, params);
      if (text !== `catalog.${key}`) return text;
    } catch {
      // The English tier below is the answer to an unreachable bundle.
    }
  }
  return fillNotice(BULK_NOTICE_ENGLISH[key], params);
}

function fillNotice(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    params[name] != null ? String(params[name]) : match,
  );
}

/** Pick a plain, JSON-cloned snapshot of a product's `keys` for revert state. */
function pickProductFields(product: Product, keys: readonly string[]): Record<string, unknown> {
  const src = product as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const v = src[key];
    out[key] = v === undefined ? null : (JSON.parse(JSON.stringify(v ?? null)) as unknown);
  }
  return out;
}

/**
 * The trail is stored and read later by administrators in languages of their
 * own, so the backend cannot write it in its reader's language
 * (`specs/conventions/module-i18n.md`): an entry stores the key its reader
 * translates, its params, and the English sentence for a reader that cannot
 * resolve the key (issue #95). The English is `i18n/en.json`'s, held equal to
 * it by `bulk-operation-log.test.ts`.
 */
const LOG_ENGLISH = {
  'bulkOperations.log.queued': 'Operation created and queued ({total} items).',
  'bulkOperations.log.reindexQueued': 'Search reindex operation created and queued.',
  'bulkOperations.log.started': 'Started processing the operation ({total} items).',
  'bulkOperations.log.finished':
    'Finished: {succeeded} succeeded, {skipped} skipped, {failed} failed ({total} in total).',
  'bulkOperations.log.itemsFailed': '{failed} items failed — see the status of each item for details.',
  'bulkOperations.log.failed': 'The operation failed: {message}',
  'bulkOperations.log.reindexed': 'Reindexed {documentCount} documents across all indexes.',
} as const;

export type BulkOperationLogKey = keyof typeof LOG_ENGLISH;
export const BULK_OPERATION_LOG_ENGLISH: Readonly<Record<BulkOperationLogKey, string>> = LOG_ENGLISH;

function logEntry(
  level: BulkOperationLogEntry['level'],
  key: BulkOperationLogKey,
  params?: Record<string, string | number>,
): BulkOperationLogEntry {
  const message = LOG_ENGLISH[key].replace(/\{(\w+)\}/g, (match, name: string) =>
    params?.[name] != null ? String(params[name]) : match,
  );
  return {
    ts: new Date().toISOString(),
    level,
    message,
    messageKey: params ? { key, params } : { key },
  };
}

function touchedFieldsOf(payload: BulkOperationPayload): string[] {
  const fields = payload.fields ?? {};
  const keys = Object.keys(fields).filter((k) => k !== 'attributeValues');
  if (fields['attributeValues'] && typeof fields['attributeValues'] === 'object') {
    for (const attrKey of Object.keys(fields['attributeValues'] as Record<string, unknown>)) {
      keys.push(`attribute:${attrKey}`);
    }
  }
  return keys;
}

function serialize(op: BulkOperation): SerializedBulkOperation {
  return {
    id: op.id,
    type: op.type,
    status: op.status,
    requestedByAdminUserId: op.requestedByAdminUserId,
    total: op.total,
    processed: op.processed,
    succeeded: op.succeeded,
    skipped: op.skipped,
    failed: op.failed,
    touchedFields: touchedFieldsOf(op.payload),
    results: (op.results as BulkUpdateOutcome[] | null) ?? null,
    logs: op.logs ?? null,
    error: op.error ?? null,
    createdAt: op.createdAt.toISOString(),
    startedAt: op.startedAt ? op.startedAt.toISOString() : null,
    finishedAt: op.finishedAt ? op.finishedAt.toISOString() : null,
    reversible: isReversible(op),
    undoStatus: op.undoStatus,
    undoneAt: op.undoneAt ? op.undoneAt.toISOString() : null,
  };
}
