import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { OrderReadPort, OrderSentQuantityEntry } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { readSentReservations, SENT_CHUNK } from './sent-reservations.js';
import { sentKey, type SentRow } from './stock-figures.js';

/** Issue #3841 — the read behind the "reserved, sent" figures. */
interface AllocationRow {
  order_item_id: string;
  quantity: number;
  warehouse_id: string;
  stock_level_id: string | null;
  named_variant_id: string | null;
}

function emAnswering(rows: AllocationRow[]): { em: EntityManager; statements: string[] } {
  const statements: string[] = [];
  const em = {
    execute: async (sql: string) => {
      statements.push(sql);
      return rows;
    },
  } as unknown as EntityManager;
  return { em, statements };
}

const ROWS: SentRow[] = [
  { id: '00000000-0000-4000-8000-000000000a01', productId: 'p1', variantId: null, warehouseId: '00000000-0000-4000-8000-000000000b01' },
];
const allocation = (n: number, stockLevelId: string | null = ROWS[0]!.id): AllocationRow => ({
  order_item_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  quantity: 1,
  warehouse_id: ROWS[0]!.warehouseId,
  stock_level_id: stockLevelId,
  named_variant_id: null,
});

type Port = Pick<OrderReadPort, 'sumSentQuantities'>;

describe('readSentReservations', () => {
  it('asks orders once per 1000 allocations in one statement for the whole page, never once per product', async () => {
    const rows = Array.from({ length: 2 * SENT_CHUNK + 500 }, (_, i) => allocation(i + 1));
    const { em, statements } = emAnswering(rows);
    const sizes: number[] = [];
    const port: Port = {
      sumSentQuantities: vi.fn(async (entries: readonly OrderSentQuantityEntry[]) => {
        sizes.push(entries.length);
        return { byKey: [{ key: sentKey(ROWS[0]!.id, null), quantity: entries.length }], byLine: [] };
      }),
    };
    const placed = await readSentReservations(em, port, ROWS, new Set(['p1']));
    expect(SENT_CHUNK).toBe(1000);
    expect(statements).toHaveLength(1);
    expect(sizes).toEqual([1000, 1000, 500]);
    expect(placed.byRow.get(ROWS[0]!.id)).toBe(2500);
  });

  it('asks nothing when the page has no open allocation', async () => {
    const port: Port = { sumSentQuantities: vi.fn() };
    const placed = await readSentReservations(emAnswering([]).em, port, ROWS, new Set(['p1']));
    expect(port.sumSentQuantities).not.toHaveBeenCalled();
    expect(placed.byRow.size).toBe(0);
  });

  it("sends an allocation's row and variant as its key, and none for one that records no row", async () => {
    const { em } = emAnswering([{ ...allocation(1), named_variant_id: 'red' }, allocation(2, null)]);
    let sent: readonly OrderSentQuantityEntry[] = [];
    const port: Port = {
      sumSentQuantities: async (entries) => {
        sent = entries;
        return { byKey: [], byLine: [] };
      },
    };
    await readSentReservations(em, port, ROWS, new Set(['p1']));
    expect(sent).toEqual([
      { orderItemId: allocation(1).order_item_id, quantity: 1, warehouseId: ROWS[0]!.warehouseId, key: sentKey(ROWS[0]!.id, 'red') },
      { orderItemId: allocation(2).order_item_id, quantity: 1, warehouseId: ROWS[0]!.warehouseId, key: null },
    ]);
  });

  // The contract test holds the same with a restricted administrator's request
  // (`backend/test/contract/inventory/admin-stock.test.ts`).
  it("asks in the system scope, whatever the caller's own reach: stock is every organization's", async () => {
    const { em } = emAnswering([allocation(1)]);
    let mode: string | undefined;
    const port: Port = {
      sumSentQuantities: async () => {
        mode = getTenantContext()?.mode;
        return { byKey: [], byLine: [] };
      },
    };
    await readSentReservations(em, port, ROWS, new Set(['p1']));
    expect(mode).toBe('system');
  });

  it('answers 503 when orders cannot answer, never "0 sent"', async () => {
    const { em } = emAnswering([allocation(1)]);
    const failing: Port = { sumSentQuantities: async () => Promise.reject(new Error('connection lost')) };
    const refusal = await readSentReservations(em, failing, ROWS, new Set(['p1'])).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(HttpError);
    expect((refusal as HttpError).statusCode).toBe(503);

    const off: Port = { sumSentQuantities: async () => Promise.reject(new HttpError(503, 'MODULE_DISABLED', "Module 'orders' is currently disabled.")) };
    const offRefusal = await readSentReservations(em, off, ROWS, new Set(['p1'])).catch((error: unknown) => error);
    expect((offRefusal as HttpError).statusCode).toBe(503);
    expect((offRefusal as HttpError).code).toBe('MODULE_DISABLED');
  });

  it('answers 503 with no port to ask', async () => {
    const refusal = await readSentReservations(emAnswering([allocation(1)]).em, undefined, ROWS, new Set(['p1'])).catch((error: unknown) => error);
    expect((refusal as HttpError).statusCode).toBe(503);
  });
});
