import { describe, expect, it, vi } from 'vitest';
import { SEARCH_INDEX_PRODUCTS_SYNCED_EVENT } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { registerModule } from './index.js';

/**
 * Spec 202 (T113, review checkpoint 5) — `catalog` subscribes to `search.index.products_synced`
 * and hands the announced channel ids to its product-page revalidation.
 *
 * The module is composed **as `registerModule` composes it**, against a recording context: every
 * seam it touches answers a chainable stub, `ctx.subscribe` keeps the handler, and `ctx.cradle`
 * answers a fake `catalogProductPageRevalidation`. Remove the subscription, or wire it to anything
 * but the revalidation's `indexSynced`, and this fails.
 */

const GOVERNED = '00000000-0000-4000-8000-0000000000c1';

/** A value every property and call of which answers another such value: the seams this file does not hold. */
function anything(): unknown {
  const target = function stub(): void {};
  const proxy: unknown = new Proxy(target, {
    get: (_t, key) => (key === 'then' ? undefined : key === Symbol.toPrimitive ? () => 'stub' : proxy),
    apply: () => proxy,
  });
  return proxy;
}

function compose() {
  const handlers = new Map<string, Array<(payload: unknown) => unknown>>();
  const revalidation = { indexSynced: vi.fn(), configured: true };
  const warn = vi.fn();
  const stub = anything();
  const ctx = new Proxy(
    {
      subscribe: (event: string, handler: (payload: unknown) => unknown) => {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      },
      cradle: () => new Proxy({ catalogProductPageRevalidation: revalidation }, { get: (t, k) => (k in t ? t[k as 'catalogProductPageRevalidation'] : stub) }),
      log: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
    } as Record<string | symbol, unknown>,
    { get: (t, key) => (key in t ? t[key] : stub) },
  ) as unknown as ModuleContext;
  registerModule(ctx);
  return { handlers, revalidation, warn };
}

describe('catalog — search.index.products_synced subscription', () => {
  it('subscribes once and hands a valid announcement’s channel ids to indexSynced', () => {
    const { handlers, revalidation, warn } = compose();
    const subscribed = handlers.get(SEARCH_INDEX_PRODUCTS_SYNCED_EVENT) ?? [];
    expect(subscribed).toHaveLength(1);
    subscribed[0]!({ eventId: 'e', occurredAt: '2026-12-01T10:00:00.000Z', channelIds: [GOVERNED], productCount: 1 });
    expect(revalidation.indexSynced).toHaveBeenCalledWith([GOVERNED]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('logs an unparsable announcement through the module log and counts it as every channel', () => {
    const { handlers, revalidation, warn } = compose();
    handlers.get(SEARCH_INDEX_PRODUCTS_SYNCED_EVENT)![0]!({ channelIds: 'everything' });
    expect(revalidation.indexSynced).toHaveBeenCalledWith('every');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
