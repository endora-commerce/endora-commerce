import { describe, expect, it } from 'vitest';
import { withProductSlugs } from './order-line-links.js';

const READER = { channelId: 'c1', languageCode: 'pl-PL', audience: { organizationId: 'o1', authenticated: true } };

function harness(available: string[], keys: Record<string, Record<string, string>>) {
  const asked: { available: string[][]; keys: string[][] } = { available: [], keys: [] };
  return {
    asked,
    deps: {
      availability: {
        filterAvailable: async (ids: readonly string[]) => {
          asked.available.push([...ids]);
          return new Set(ids.filter((id) => available.includes(id)));
        },
      },
      urlKeys: {
        effectiveKeys: async (ids: readonly string[]) => {
          asked.keys.push([...ids]);
          return new Map(ids.filter((id) => keys[id]).map((id) => [id, new Map(Object.entries(keys[id]!))]));
        },
      },
    },
  };
}

describe('withProductSlugs', () => {
  it('answers each line the key of its product in the reader\'s language', async () => {
    const { deps } = harness(['a'], { a: { 'pl-PL': 'wiertarka', 'en-US': 'drill' } });
    expect(await withProductSlugs(deps, [{ id: '1', productId: 'a' }], READER)).toEqual([
      { id: '1', productId: 'a', productSlug: 'wiertarka' },
    ]);
  });

  it('answers null for a product the reader cannot open, and does not ask for its key', async () => {
    const { deps, asked } = harness(['a'], { a: { 'pl-PL': 'wiertarka' }, gone: { 'pl-PL': 'ukryty' } });
    const lines = await withProductSlugs(deps, [{ productId: 'a' }, { productId: 'gone' }], READER);
    expect(lines.map((l) => l.productSlug)).toEqual(['wiertarka', null]);
    expect(asked.keys).toEqual([['a']]);
  });

  it('asks once for all lines, and once for a product on two lines', async () => {
    const { deps, asked } = harness(['a', 'b'], { a: { 'pl-PL': 'ka' }, b: { 'pl-PL': 'kb' } });
    const lines = await withProductSlugs(deps, [{ productId: 'a' }, { productId: 'b' }, { productId: 'a' }], READER);
    expect(lines.map((l) => l.productSlug)).toEqual(['ka', 'kb', 'ka']);
    expect(asked).toEqual({ available: [['a', 'b']], keys: [['a', 'b']] });
  });

  it('asks nothing for an order without lines, nor for keys when no product can be opened', async () => {
    const none = harness([], {});
    expect(await withProductSlugs(none.deps, [], READER)).toEqual([]);
    expect(none.asked).toEqual({ available: [], keys: [] });
    const gone = harness([], {});
    await withProductSlugs(gone.deps, [{ productId: 'x' }], READER);
    expect(gone.asked.keys).toEqual([]);
  });
});
