import { describe, expect, it } from 'vitest';
import { OrderReadService } from './order-read-port.js';

/**
 * Issue #3258 — `listItems` and `listItemsForOrders` answer an order's lines in the order page's
 * display order (`order-line-order.ts`): groups by position, each group's lines by
 * `(position, createdAt, id)`, then the ungrouped lines the same way. Every line of an order is
 * saved in the same moment, so `(createdAt, id)` alone left the order to the random id, and a new
 * invoice listed the products in that order.
 *
 * The fake entity manager sorts as Postgres would by the `orderBy` it is given, so what the port
 * asks for is what decides the answer.
 */
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const SAME_MOMENT = new Date('2026-12-25T12:34:49.109Z');
const EARLIER = new Date('2026-12-25T12:34:48.734Z');

interface Row {
  id: string;
  orderId: string;
  groupId?: string | null;
  position: number;
  createdAt: Date;
  name: string;
}

interface GroupRow {
  id: string;
  orderId: string;
  name: string;
  position: number;
  createdAt: Date;
}

function compareBy(orderBy: Record<string, 'asc' | 'desc'>) {
  return (a: Record<string, unknown>, b: Record<string, unknown>): number => {
    for (const [field, direction] of Object.entries(orderBy)) {
      const x = a[field] instanceof Date ? (a[field] as Date).getTime() : (a[field] as string | number);
      const y = b[field] instanceof Date ? (b[field] as Date).getTime() : (b[field] as string | number);
      if (x === y) continue;
      return (x < y ? -1 : 1) * (direction === 'desc' ? -1 : 1);
    }
    return 0;
  };
}

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([field, condition]) => {
    if (condition && typeof condition === 'object' && '$in' in condition) {
      return (condition.$in as unknown[]).includes(row[field]);
    }
    return row[field] === condition;
  });
}

function port(items: Row[], groups: GroupRow[] = []) {
  const em = {
    find: async (
      entity: { name: string },
      where: Record<string, unknown>,
      options?: { orderBy?: Record<string, 'asc' | 'desc'> },
    ) => {
      const table: Record<string, unknown>[] =
        entity.name === 'OrderItem' ? items.map((r) => ({ ...r })) : entity.name === 'OrderItemGroup' ? groups.map((g) => ({ ...g })) : [];
      const rows = table.filter((row) => matches(row, where));
      return options?.orderBy ? rows.sort(compareBy(options.orderBy)) : rows;
    },
  };
  return new OrderReadService(() => em as never, {} as never, () => ({}) as never);
}

const names = (records: Array<{ productSnapshot?: { name?: string } | null }>): Array<string | undefined> =>
  records.map((r) => r.productSnapshot?.name);

function row(over: Partial<Row> & Pick<Row, 'id' | 'orderId' | 'name'>): Row {
  return { position: 0, createdAt: SAME_MOMENT, groupId: null, ...over };
}

// `toOrderItemRecord` reads the product's name from the snapshot; the rows carry it there.
function withSnapshot(rows: Row[]): Row[] {
  return rows.map((r) => ({ ...r, productSnapshot: { name: r.name } }) as Row);
}

describe('OrderReadService — the lines in the order page order (#3258)', () => {
  it('answers the lines of one order by position when every line was saved in the same moment', async () => {
    // The wrenches' id sorts first, as on order A of the issue.
    const items = withSnapshot([
      row({ id: '20000000-0000-4000-8000-000000000001', orderId: A, name: 'Bolts 0001', position: 0 }),
      row({ id: '10000000-0000-4000-8000-000000000002', orderId: A, name: 'Wrenches 0002', position: 1 }),
    ]);
    expect(names(await port(items).listItems(A))).toEqual(['Bolts 0001', 'Wrenches 0002']);
  });

  it('answers a grouped order group by group, then the ungrouped lines', async () => {
    const groups: GroupRow[] = [
      { id: 'g-second', orderId: A, name: 'Second', position: 1, createdAt: SAME_MOMENT },
      { id: 'g-first', orderId: A, name: 'First', position: 0, createdAt: SAME_MOMENT },
    ];
    const items = withSnapshot([
      row({ id: '00000000-0000-4000-8000-000000000001', orderId: A, name: 'loose', position: 0 }),
      row({ id: '00000000-0000-4000-8000-000000000002', orderId: A, name: 'second-0', groupId: 'g-second', position: 0 }),
      row({ id: '00000000-0000-4000-8000-000000000003', orderId: A, name: 'first-1', groupId: 'g-first', position: 1 }),
      row({ id: '00000000-0000-4000-8000-000000000004', orderId: A, name: 'first-0', groupId: 'g-first', position: 0 }),
    ]);
    expect(names(await port(items, groups).listItems(A))).toEqual(['first-0', 'first-1', 'second-0', 'loose']);
  });

  it('keeps (createdAt, id) for lines saved before position existed (all at position 0)', async () => {
    const items = withSnapshot([
      row({ id: '00000000-0000-4000-8000-000000000009', orderId: A, name: 'older', createdAt: EARLIER }),
      row({ id: '00000000-0000-4000-8000-000000000002', orderId: A, name: 'newer-b' }),
      row({ id: '00000000-0000-4000-8000-000000000001', orderId: A, name: 'newer-a' }),
    ]);
    expect(names(await port(items).listItems(A))).toEqual(['older', 'newer-a', 'newer-b']);
  });

  it('listItemsForOrders answers each order in that same order, order after order', async () => {
    const groups: GroupRow[] = [{ id: 'g-b', orderId: B, name: 'Only', position: 0, createdAt: SAME_MOMENT }];
    const items = withSnapshot([
      row({ id: '20000000-0000-4000-8000-000000000001', orderId: A, name: 'A-bolts', position: 0 }),
      row({ id: '10000000-0000-4000-8000-000000000002', orderId: A, name: 'A-wrenches', position: 1 }),
      row({ id: '30000000-0000-4000-8000-000000000003', orderId: B, name: 'B-loose', position: 0 }),
      row({ id: '40000000-0000-4000-8000-000000000004', orderId: B, name: 'B-grouped', groupId: 'g-b', position: 0 }),
    ]);
    const records = await port(items, groups).listItemsForOrders([B, A]);
    expect(records.map((r) => r.orderId)).toEqual([A, A, B, B]);
    expect(names(records)).toEqual(['A-bolts', 'A-wrenches', 'B-grouped', 'B-loose']);
  });

  it('answers nothing, and reads nothing, for no order ids', async () => {
    expect(await port([]).listItemsForOrders([])).toEqual([]);
  });
});
