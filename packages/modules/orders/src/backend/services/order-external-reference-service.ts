import type { EntityManager } from '@mikro-orm/postgresql';
import { LockMode } from '@mikro-orm/core';
import type { z } from 'zod';
import {
  ERROR_CODES,
  isUuidShape,
  orderExternalReferenceSystemSchema,
  orderExternalReferenceWriteSchema,
  type AdminOrderExternalReference,
  type OrderExternalReference as OrderExternalReferenceRecord,
  type OrderExternalReferencePort,
  type OrderExternalReferenceWrite,
  type OrderItemSyncedReference,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { withCallerOptions, type CallerOptions, type Command, type CommandBus } from '@endora-commerce/platform/commands';
import { Order } from '../entities/order.entity.js';
import { OrderExternalReference } from '../entities/order-external-reference.entity.js';
import { OrderItem } from '../entities/order-item.entity.js';

/** Ids per `in (…)` list: a warehouse can hold thousands of unreleased allocations. */
const SYNCED_ITEMS_CHUNK = 1000;

/** The audit action every recorded change carries. */
export const ORDER_EXTERNAL_REFERENCE_SET_ACTION = 'order.external_reference.set';

/**
 * `orderExternalReferencePort` (issue #1030) — the reads of what an integration
 * records on an order about the external system it hands the order to. The
 * write is `orderCommandPort.setExternalReference`, which runs
 * {@link setOrderExternalReference}; the port's own `set` was removed in
 * 0.114.0 (`specs/186-aggregate-ports/` US12).
 *
 * The reads are plain reads on the module's own entity, which is org-scoped:
 * the tenant filter is what confines them, and a malformed argument answers
 * empty rather than refusing.
 */
export class OrderExternalReferenceService implements OrderExternalReferencePort {
  constructor(
    private readonly deps: {
      emFactory: () => EntityManager;
    },
  ) {}

  async get(orderId: string, system: string): Promise<OrderExternalReferenceRecord | null> {
    if (!isUuidShape(orderId) || !orderExternalReferenceSystemSchema.safeParse(system).success) return null;
    const row = await this.deps.emFactory().findOne(OrderExternalReference, { orderId, system });
    return row ? toRecord(row) : null;
  }

  async listForOrder(orderId: string): Promise<OrderExternalReferenceRecord[]> {
    if (!isUuidShape(orderId)) return [];
    return (await listExternalReferenceRows(this.deps.emFactory(), orderId)).map(toRecord);
  }

  async findOrderIds(system: string, reference: string): Promise<string[]> {
    if (!orderExternalReferenceSystemSchema.safeParse(system).success || reference.length === 0) return [];
    const rows = await this.deps.emFactory().find(
      OrderExternalReference,
      { system, reference },
      { orderBy: { orderId: 'asc' } },
    );
    return rows.map((row) => row.orderId);
  }

  /**
   * Two reads on this module's own entities, both under the tenant filter: the
   * lines, then the `synced` entries of their orders. A system context (an
   * unbound API key's request, a worker) sees every organization; an
   * organization's context sees its own orders only.
   */
  async listItemsSyncedBy(
    system: string,
    orderItemIds: readonly string[],
    notAfter: Date,
  ): Promise<OrderItemSyncedReference[]> {
    if (!orderExternalReferenceSystemSchema.safeParse(system).success) return [];
    const ids = [...new Set(orderItemIds.filter((id) => isUuidShape(id)).map((id) => id.toLowerCase()))];
    if (ids.length === 0 || Number.isNaN(notAfter.getTime())) return [];
    const em = this.deps.emFactory();
    const answer: OrderItemSyncedReference[] = [];
    for (let start = 0; start < ids.length; start += SYNCED_ITEMS_CHUNK) {
      const items = await em.find(OrderItem, { id: { $in: ids.slice(start, start + SYNCED_ITEMS_CHUNK) } });
      if (items.length === 0) continue;
      const orderIds = [...new Set(items.map((item) => item.orderId))];
      const synced = await em.find(OrderExternalReference, {
        orderId: { $in: orderIds },
        system,
        state: 'synced',
        updatedAt: { $lte: notAfter },
      });
      const syncedOrderIds = new Set(synced.map((row) => row.orderId));
      for (const item of items) {
        if (!syncedOrderIds.has(item.orderId)) continue;
        answer.push({
          orderItemId: item.id,
          orderId: item.orderId,
          productId: item.productId,
          variantId: item.variantId ?? null,
        });
      }
    }
    return answer;
  }
}

/**
 * `order.external_reference.set` — the write `orderCommandPort.setExternalReference`
 * runs. Refusals first: a system key or a value outside the published schemas
 * is `400 VALIDATION_FAILED` before any Command runs, a malformed order id the
 * `404 ORDER_NOT_FOUND` an unknown one is. `caller` is the port caller's
 * `source` and extension input.
 *
 * **The entry names, it does not quote** (issue #470): `{ system, state }`
 * before, and the same plus `changedFields` after. The reference and the
 * message are read from the row, never from the audit log.
 *
 * **One Command per write.** The order row is read `for update` inside the
 * Command's transaction, which both refuses an order the caller's tenant
 * context cannot see and serialises two writers of the same order, so the
 * unique `(order_id, system)` row is created once. A write whose outcome
 * equals the stored entry answers `skipAudit` and touches nothing — a sync
 * loop resends, and a resend is not a change.
 */
export async function setOrderExternalReference(
  commandBus: Pick<CommandBus, 'run'>,
  input: { orderId: string; system: string; value: OrderExternalReferenceWrite },
  caller: CallerOptions = {},
): Promise<OrderExternalReferenceRecord> {
  const key = parseOr400(orderExternalReferenceSystemSchema, input.system, 'system');
  const write = parseOr400(orderExternalReferenceWriteSchema, input.value, 'value');
  if (!isUuidShape(input.orderId)) throw orderNotFound();
  return commandBus.run(withCallerOptions(setCommand(input.orderId, key, write), caller));
}

/** Every system's entry for one order, by system key — the port's read and the admin detail's. */
export function listExternalReferenceRows(em: EntityManager, orderId: string): Promise<OrderExternalReference[]> {
  return em.find(OrderExternalReference, { orderId }, { orderBy: { system: 'asc' } });
}

/** The admin order detail's shape of one entry. */
export function toAdminExternalReference(row: OrderExternalReference): AdminOrderExternalReference {
  return { ...snapshot(row), updatedAt: row.updatedAt.toISOString() };
}

function setCommand(
  orderId: string,
  system: string,
  write: OrderExternalReferenceWrite,
): Command<OrderExternalReferenceRecord> {
  return {
    action: ORDER_EXTERNAL_REFERENCE_SET_ACTION,
    objectType: 'order',
    objectId: orderId,
    run: async ({ em }) => {
      const order = await em.findOne(Order, { id: orderId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!order) throw orderNotFound();
      const existing = await em.findOne(OrderExternalReference, { orderId, system });
      const stored = existing ? snapshot(existing) : null;
      const next = {
        system,
        reference: write.reference === undefined ? (stored?.reference ?? null) : write.reference,
        state: write.state,
        message: write.message ?? null,
      };
      if (
        existing &&
        stored &&
        stored.reference === next.reference &&
        stored.state === next.state &&
        stored.message === next.message
      ) {
        return { result: toRecord(existing), skipAudit: true };
      }
      const row = existing ?? new OrderExternalReference();
      if (!existing) {
        row.organizationId = order.organizationId;
        row.orderId = orderId;
        row.system = system;
      }
      row.reference = next.reference;
      row.state = next.state;
      row.message = next.message;
      row.updatedAt = new Date();
      em.persist(row);
      await em.flush();
      return {
        result: toRecord(row),
        before: stored ? { system: stored.system, state: stored.state } : null,
        after: { system, state: next.state, changedFields: changedFieldNames(stored, next) },
      };
    },
  };
}

/**
 * The sorted names of what a write changed, against nothing for a first entry
 * (issue #470, `specs/conventions/audit-state.md`): the audit entry records
 * the system key, the state code and these names, never the outside system's
 * reference or the message, which stay on the row.
 */
function changedFieldNames(
  stored: ReturnType<typeof snapshot> | null,
  next: ReturnType<typeof snapshot>,
): string[] {
  const fields = ['message', 'reference', 'state', 'system'] as const;
  return fields.filter((field) => (stored?.[field] ?? null) !== next[field]);
}

/** What an entry says, with the ORM's hydrated `undefined` read as the `null` it stores. */
function snapshot(row: OrderExternalReference): {
  system: string;
  reference: string | null;
  state: OrderExternalReferenceRecord['state'];
  message: string | null;
} {
  return { system: row.system, reference: row.reference ?? null, state: row.state, message: row.message ?? null };
}

function toRecord(row: OrderExternalReference): OrderExternalReferenceRecord {
  return { orderId: row.orderId, ...snapshot(row), updatedAt: row.updatedAt };
}

function orderNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
}

function parseOr400<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new HttpError(
      400,
      ERROR_CODES.VALIDATION_FAILED,
      parsed.error.issues.map((i) => `${[label, ...i.path].join('.')}: ${i.message}`).join(' '),
      parsed.error.issues.map((i) => ({ path: [label, ...i.path].join('.'), issue: i.message })),
    );
  }
  return parsed.data;
}
