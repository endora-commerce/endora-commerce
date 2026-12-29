import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { OrderReadPort, OrderSentLine } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { readSentReservations } from './sent-reservations.js';
import type { SentRow } from './stock-figures.js';

/** Issue #3841 — the read behind the "reserved, sent" figures. */
interface SumRow {
  stock_level_id: string | null;
  named_variant_id: string | null;
  warehouse_id: string;
  product_id: string;
  line_variant_id: string | null;
  quantity: number;
}

function emAnswering(rows: SumRow[]): { em: EntityManager; statements: Array<{ sql: string; params: unknown[] }> } {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const em = {
    execute: async (sql: string, params: unknown[]) => {
      statements.push({ sql, params });
      return rows;
    },
  } as unknown as EntityManager;
  return { em, statements };
}

const ROW: SentRow = { id: '00000000-0000-4000-8000-000000000a01', productId: '00000000-0000-4000-8000-000000000c01', variantId: null, warehouseId: '00000000-0000-4000-8000-000000000b01' };
const PRODUCTS = new Set([ROW.productId]);
const line = (n: number, variantId: string | null = null): OrderSentLine => ({
  orderItemId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  productId: ROW.productId,
  variantId,
});
type Port = Pick<OrderReadPort, 'listSentLines'>;

describe('readSentReservations', () => {
  it('asks orders once for the sent lines of the page, then sums their allocations in one statement, whatever their number', async () => {
    const lines = Array.from({ length: 2500 }, (_, i) => line(i + 1));
    const { em, statements } = emAnswering([
      { stock_level_id: ROW.id, named_variant_id: 'red', warehouse_id: ROW.warehouseId, product_id: ROW.productId, line_variant_id: 'red', quantity: 3 },
      { stock_level_id: null, named_variant_id: null, warehouse_id: ROW.warehouseId, product_id: ROW.productId, line_variant_id: null, quantity: 4 },
    ]);
    const port: Port = { listSentLines: vi.fn(async () => lines) };
    const placed = await readSentReservations(em, port, [ROW], PRODUCTS);
    expect(port.listSentLines).toHaveBeenCalledExactlyOnceWith([ROW.productId]);
    expect(statements).toHaveLength(1);
    // The line ids go to the statement as one array, never one parameter each.
    expect(statements[0]!.params).toHaveLength(5);
    expect(String(statements[0]!.params[0]).split(',')).toHaveLength(2500);
    expect(placed.byRow.get(ROW.id)).toBe(7);
    expect(placed.byVariantWarehouse.get(`red:${ROW.warehouseId}`)).toBe(3);
  });

  it('reads no allocation when no line is sent, and asks nothing for an empty page', async () => {
    const { em, statements } = emAnswering([]);
    const placed = await readSentReservations(em, { listSentLines: async () => [] }, [ROW], PRODUCTS);
    expect(statements).toHaveLength(0);
    expect(placed.byRow.size).toBe(0);
    const port: Port = { listSentLines: vi.fn() };
    await readSentReservations(em, port, [], new Set());
    expect(port.listSentLines).not.toHaveBeenCalled();
  });

  // The contract test holds the same with a restricted administrator's request
  // (`backend/test/contract/inventory/admin-stock.test.ts`).
  it("asks in the system scope, whatever the caller's own reach: stock is every organization's", async () => {
    let mode: string | undefined;
    const port: Port = {
      listSentLines: async () => {
        mode = getTenantContext()?.mode;
        return [];
      },
    };
    await readSentReservations(emAnswering([]).em, port, [ROW], PRODUCTS);
    expect(mode).toBe('system');
  });

  it('answers 503 when orders cannot answer, never "0 sent"', async () => {
    const { em } = emAnswering([]);
    const failing: Port = { listSentLines: async () => Promise.reject(new Error('connection lost')) };
    const refusal = await readSentReservations(em, failing, [ROW], PRODUCTS).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(HttpError);
    expect((refusal as HttpError).statusCode).toBe(503);

    const off: Port = { listSentLines: async () => Promise.reject(new HttpError(503, 'MODULE_DISABLED', "Module 'orders' is currently disabled.")) };
    const offRefusal = await readSentReservations(em, off, [ROW], PRODUCTS).catch((error: unknown) => error);
    expect((offRefusal as HttpError).statusCode).toBe(503);
    expect((offRefusal as HttpError).code).toBe('MODULE_DISABLED');
  });

  it('answers 503 with no port to ask', async () => {
    const refusal = await readSentReservations(emAnswering([]).em, undefined, [ROW], PRODUCTS).catch((error: unknown) => error);
    expect((refusal as HttpError).statusCode).toBe(503);
  });
});
