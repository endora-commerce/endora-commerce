import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ProductSummary } from '@endora-commerce/contracts';
import { ProductRow } from '../../components/ProductRow';
import { moduleActionPresence } from '../../lib/module-action-presence';

vi.mock('next/navigation', () => ({ usePathname: () => '/catalog' }));

/**
 * The picture's column in the list view is 88 px wide, and 64 px below 920 px. A picture with a
 * width of its own ran over the product's name there; one that fills its column cannot.
 */
describe('the picture of a list row', () => {
  it('takes the width of its column and has none of its own', () => {
    const product = { id: '1', slug: 'bolt', name: 'Bolt', sku: 'B-1', price: null, primaryAssetUrl: '/bolt.png' } as unknown as ProductSummary;
    const html = renderToString(<ProductRow product={product} locale="en-US" presence={moduleActionPresence({ isPresent: () => true })} />);
    const classes = (/<a [^>]*aria-label="Bolt"[^>]*>/.exec(html)?.[0].match(/class="([^"]*)"/)?.[1] ?? '').split(' ');
    expect(classes).toEqual(expect.arrayContaining(['aspect-square', 'w-full']));
    expect(classes.filter((name) => /(^|:)(min-)?[wh]-\[/.test(name))).toEqual([]);
  });
});
