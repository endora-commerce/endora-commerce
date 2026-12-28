import { describe, expect, it, vi } from 'vitest';
import { renderEmailHtml } from '../render/render-email-html.js';
import { renderEmailText } from '../render/render-email-text.js';
import { catalogIdsIn, isAutomaticProductHref, resolveCatalogLinks, withCatalogLinks } from './catalog-links.js';

const card = (props: Record<string, unknown>): Record<string, unknown> => ({
  type: 'catalog.EmailProductCard',
  props: { productId: 'p1', productSlug: 'drill', title: 'Drill', ctaLabel: 'View', ...props },
});
const tree = (...content: unknown[]): { root: object; content: unknown[] } => ({ root: { props: {} }, content });

const links = {
  products: new Map([['p1', 'https://shop.example/pl/p/wiertarka']]),
  categories: new Map([['c1', 'https://shop.example/pl/c/narzedzia']]),
};
const hrefOf = (props: Record<string, unknown>): unknown =>
  (withCatalogLinks(tree(card(props)), links).content[0] as { props: Record<string, unknown> }).props['href'];

describe('withCatalogLinks (issue #3269)', () => {
  it('links a card with no link of its own, and one saved with the address the builder wrote', () => {
    expect(hrefOf({ href: '' })).toBe('https://shop.example/pl/p/wiertarka');
    expect(hrefOf({ href: 'http://localhost:3000/p/drill' })).toBe('https://shop.example/pl/p/wiertarka');
  });

  it('keeps a link the author typed', () => {
    for (const href of ['https://shop.example/sale', 'https://shop.example/p/drill?utm=1', '{{var offerUrl}}'])
      expect(hrefOf({ href })).toBe(href);
    expect(hrefOf({ href: 'https://outlet.example/p/drill', hrefTyped: true })).toBe('https://outlet.example/p/drill');
  });

  it('leaves a product with no page in the shop without a link, and a card with no product as it is', () => {
    expect(hrefOf({ productId: 'gone', href: 'http://localhost:3000/p/drill' })).toBe('');
    expect(hrefOf({ productId: '', href: 'http://localhost:3000/p/drill' })).toBe('http://localhost:3000/p/drill');
  });

  it('links the grids, inside a section too, and both parts of the message carry the link', () => {
    const content = tree({
      type: 'transactional_emails.EmailSection',
      props: {
        content: [
          { type: 'catalog.EmailProductGrid', props: { items: [{ productId: 'p1', title: 'Drill', href: 'http://localhost:3000/p/drill' }] } },
          { type: 'catalog.EmailCategoryGrid', props: { items: [{ categoryId: 'c1', title: 'Tools', href: 'http://localhost:3000/c/tools' }] } },
        ],
      },
    });
    const linked = withCatalogLinks(content, links) as never;
    for (const part of [renderEmailHtml(linked, {}), renderEmailText(linked, {})]) {
      expect(part).toContain('https://shop.example/pl/p/wiertarka');
      expect(part).toContain('https://shop.example/pl/c/narzedzia');
      expect(part).not.toContain('localhost');
    }
    expect(JSON.stringify(content)).toContain('localhost'); // the stored tree is not written to
  });
});

describe('resolveCatalogLinks', () => {
  const scope = { salesChannelId: 'ch', language: 'pl-PL' };

  it('asks once for the body and the blocks it embeds', async () => {
    const resolve = vi.fn(async () => links);
    const parts = { content: tree(card({})), embeds: { blocks: { promo: tree({ type: 'catalog.EmailCategoryGrid', props: { items: [{ categoryId: 'c1' }] } }) } } };
    const out = await resolveCatalogLinks(parts, scope, resolve);
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ productIds: ['p1'], categoryIds: ['c1'], ...scope });
    expect(JSON.stringify(out)).toContain('/pl/c/narzedzia');
  });

  it('asks nothing for an e-mail that shows neither, or whose links the author typed', async () => {
    const resolve = vi.fn(async () => links);
    await resolveCatalogLinks(tree({ type: 'transactional_emails.EmailText', props: { text: 'x' } }), scope, resolve);
    await resolveCatalogLinks(tree(card({ href: 'https://shop.example/sale' })), scope, resolve);
    expect(resolve).not.toHaveBeenCalled();
    expect(catalogIdsIn(null)).toEqual({ productIds: [], categoryIds: [] });
  });
});

it('a malformed address is a typed one', () => {
  expect(isAutomaticProductHref({ productSlug: 'drill', href: 'http://localhost/p/%E0%A4%A' })).toBe(false);
});
