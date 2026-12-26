import type { EntityManager } from '@mikro-orm/postgresql';
import { arrangeLineGroups, flattenSections, type LineGroup } from '@endora-commerce/contracts';
import { OrderItem } from '../entities/order-item.entity.js';
import { OrderItemGroup } from '../entities/order-item-group.entity.js';

/**
 * Feature 159 (research R-6, FR-011) — the one display order of an order's
 * lines: groups by position, each group's lines by `(position, createdAt, id)`,
 * then the ungrouped lines the same way. An order placed before the feature
 * (every line at position 0) keeps its `(createdAt, id)` order.
 */
export const ORDER_LINE_STORAGE_ORDER = { position: 'asc', createdAt: 'asc', id: 'asc' } as const;

export interface ArrangedOrderLines {
  /** The order's groups, by position (an order stores no empty group). */
  readonly groups: LineGroup[];
  /** The lines in display order. */
  readonly lines: OrderItem[];
}

/** Read an order's groups and lines and answer them in the display order. */
export async function loadArrangedOrderLines(em: EntityManager, orderId: string): Promise<ArrangedOrderLines> {
  const [groups, lines] = await Promise.all([
    em.find(OrderItemGroup, { orderId }, { orderBy: { position: 'asc' } }),
    em.find(OrderItem, { orderId }, { orderBy: ORDER_LINE_STORAGE_ORDER }),
  ]);
  const lineGroups = groups.map((group) => ({ id: group.id, name: group.name, position: group.position }));
  return {
    groups: lineGroups,
    lines: flattenSections(arrangeLineGroups(lineGroups, lines, { includeEmptyGroups: true })),
  };
}

/**
 * Issue #3258 — the lines of several orders, order by order (by order id), each order's lines in
 * the display order of `loadArrangedOrderLines`. Two reads, whatever the number of orders.
 */
export async function loadArrangedLinesForOrders(em: EntityManager, orderIds: readonly string[]): Promise<OrderItem[]> {
  if (orderIds.length === 0) return [];
  const ids = [...orderIds];
  const [groups, lines] = await Promise.all([
    em.find(OrderItemGroup, { orderId: { $in: ids } }, { orderBy: { orderId: 'asc', position: 'asc' } }),
    em.find(OrderItem, { orderId: { $in: ids } }, { orderBy: { orderId: 'asc', ...ORDER_LINE_STORAGE_ORDER } }),
  ]);
  const groupsByOrder = new Map<string, LineGroup[]>();
  for (const group of groups) {
    const list = groupsByOrder.get(group.orderId) ?? [];
    list.push({ id: group.id, name: group.name, position: group.position });
    groupsByOrder.set(group.orderId, list);
  }
  const linesByOrder = new Map<string, OrderItem[]>();
  for (const line of lines) {
    const list = linesByOrder.get(line.orderId) ?? [];
    list.push(line);
    linesByOrder.set(line.orderId, list);
  }
  return [...linesByOrder.keys()]
    .sort()
    .flatMap((orderId) =>
      flattenSections(arrangeLineGroups(groupsByOrder.get(orderId) ?? [], linesByOrder.get(orderId) ?? [])),
    );
}
