import { EventBus } from '@endora-commerce/platform/events';
import { describe, expect, it, vi } from 'vitest';

import { INVENTORY_ADJUSTED_EVENT, type StockLevelChange } from '../commands/stock-level.commands.js';
import { dispatchAdjustedEvents, STOCK_SYNC_EVENT_DISPATCH_CONCURRENCY } from './stock-sync-service.js';

// `specs/219-erp-stock-sync/` FR-022 — a completion's events go out bounded,
// all of them, and one failing handler stops none of the others.

function changes(count: number): StockLevelChange[] {
  return Array.from({ length: count }, (_, index) => ({
    productId: `product-${index}`,
    warehouseId: 'warehouse',
    variantId: null,
    before: 0,
    after: index + 1,
  }));
}

describe('dispatchAdjustedEvents', () => {
  it('keeps at most the bound in flight and dispatches every event', async () => {
    const bus = new EventBus();
    let inFlight = 0;
    let peak = 0;
    const seen: string[] = [];
    bus.on(INVENTORY_ADJUSTED_EVENT, async (event) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      seen.push((event as unknown as StockLevelChange).productId);
      inFlight -= 1;
    });

    await dispatchAdjustedEvents(bus, changes(50), 'sync');

    expect(seen).toHaveLength(50);
    expect(new Set(seen).size).toBe(50);
    expect(peak).toBe(STOCK_SYNC_EVENT_DISPATCH_CONCURRENCY);
  });

  it('names the run on every event', async () => {
    const bus = new EventBus();
    const runs: unknown[] = [];
    bus.on(INVENTORY_ADJUSTED_EVENT, async (event) => {
      runs.push((event as unknown as { syncId?: string }).syncId);
    });

    await dispatchAdjustedEvents(bus, changes(2), 'run-7');

    expect(runs).toEqual(['run-7', 'run-7']);
  });

  it('carries on past a handler that throws', async () => {
    const bus = new EventBus();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const seen: string[] = [];
    bus.on(INVENTORY_ADJUSTED_EVENT, async (event) => {
      const productId = (event as unknown as StockLevelChange).productId;
      if (productId === 'product-3') throw new Error('handler failed');
      seen.push(productId);
    });

    await expect(dispatchAdjustedEvents(bus, changes(10), 'sync')).resolves.toBeUndefined();

    expect(seen).toHaveLength(9);
    expect(seen).not.toContain('product-3');
    warn.mockRestore();
  });

  it('carries on past a dispatch that rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const emitted: string[] = [];
    let calls = 0;
    const bus = {
      emit: (_name: string, payload: unknown) => {
        emitted.push((payload as StockLevelChange).productId);
      },
      run: async <T>(fn: () => Promise<T>): Promise<T> => {
        calls += 1;
        if (calls === 2) throw new Error('dispatch failed');
        return fn();
      },
    } as unknown as Pick<EventBus, 'emit' | 'run'>;

    await dispatchAdjustedEvents(bus, changes(5), 'sync', 2);

    expect(calls).toBe(5);
    expect(emitted).toHaveLength(4);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('does nothing for no change', async () => {
    const run = vi.fn();
    await dispatchAdjustedEvents({ emit: vi.fn(), run } as unknown as Pick<EventBus, 'emit' | 'run'>, [], 'sync');
    expect(run).not.toHaveBeenCalled();
  });
});
