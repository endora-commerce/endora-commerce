import type { StatusTransitionRecord } from '../domain/status-authorship.js';

/**
 * The audit read of an order's status history, narrowed to the one call (issue #284).
 *
 * `audit_log_entries` is a kernel table and a module may relate into the
 * kernel, so this is the kernel's own `AuditPort` seen through the single
 * method that is used — structural, so nothing here depends on the writer half
 * and a unit test can hand over a list of rows without an EntityManager.
 */
export interface OrderTransitionHistoryReader {
  findByObjectIds(input: {
    action: string;
    objectType: string;
    objectIds: readonly string[];
  }): Promise<
    ReadonlyArray<{
      objectId: string;
      actedAt: Date;
      stateAfter?: Record<string, unknown> | null;
      actorAdminUserId?: string | null;
      impersonatedCustomerAccountId?: string | null;
      actorCustomerAccountId?: string | null;
      /** The caller's code, its own column since 0.116.0 (issue #2672). */
      callerSource?: string | null;
    }>
  >;
}

/** One entry as the domain reads it (`domain/status-authorship.ts`). */
export function statusTransitionRecordOf(
  entry: Awaited<ReturnType<OrderTransitionHistoryReader['findByObjectIds']>>[number],
): StatusTransitionRecord {
  return {
    orderId: entry.objectId,
    actedAt: entry.actedAt,
    statusAfter: readStatus(entry.stateAfter),
    actorAdminUserId: entry.actorAdminUserId ?? null,
    impersonatedCustomerAccountId: entry.impersonatedCustomerAccountId ?? null,
    actorCustomerAccountId: entry.actorCustomerAccountId ?? null,
    callerSource: entry.callerSource ?? null,
    source: readSource(entry.stateAfter),
  };
}

/** `stateAfter.status` when the entry carries a readable one, else `null`. */
function readStatus(state: Record<string, unknown> | null | undefined): string | null {
  const status = state?.['status'];
  return typeof status === 'string' ? status : null;
}

/**
 * `stateAfter.source` when the entry carries a code, else `null`: the caller's
 * code on an entry recorded before 0.116.0 (issue #2672). An
 * `order.status_transition` state has no `source` of its own.
 */
function readSource(state: Record<string, unknown> | null | undefined): string | null {
  const source = state?.['source'];
  return typeof source === 'string' ? source : null;
}
