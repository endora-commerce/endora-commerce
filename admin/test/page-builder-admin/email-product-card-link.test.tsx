import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { Config } from '@puckeditor/core';
import { cleanup, screen } from '@testing-library/react';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/**
 * Issue #3269 — a product card stores the product, and a link only when the author typed one. The
 * builder used to store the address it made itself in the same field, so after another product was
 * chosen the button still opened the first one.
 */

const get = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: (path: string) => get(path), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

let puckConfig: Config | null = null;

vi.mock('@puckeditor/core', async () => {
  const actual = await vi.importActual<typeof import('@puckeditor/core')>('@puckeditor/core');
  function Probe({ config }: { config: Config }): ReactElement {
    puckConfig = config;
    return <output data-testid="puck" />;
  }
  return { ...actual, Puck: Probe };
});

vi.mock('../../../packages/page-builder-admin/src/chrome/cms-page-builder-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../packages/page-builder-admin/src/chrome/cms-page-builder-api');
  return {
    ...actual,
    getPageBuilderColorPalette: vi.fn(async () => []),
    getPageBuilderDescriptor: vi.fn(async () => ({ schemaVersion: 1, components: [], categories: [] })),
  };
});

vi.mock('../../../packages/page-builder-admin/src/email/email-templates-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../packages/page-builder-admin/src/email/email-templates-api');
  return { ...actual, getEmailBranding: vi.fn(async () => ({ logoUrl: '' })) };
});

const { EmailEditorPane, buildPreviewHtml } = await import('../../../packages/page-builder-admin/src/email/EmailEditorPane');

const PRODUCTS = [
  { id: 'p1', slug: 'drill', name: 'Drill', sku: 'D' },
  { id: 'p2', slug: 'saw', name: 'Saw', sku: 'S' },
];

beforeEach(async () => {
  get.mockImplementation(async (path: string) => {
    if (path.startsWith('/api/v1/admin/catalog/products?')) {
      const slugs = new URLSearchParams(path.split('?')[1]).get('slugs')?.split(',') ?? [];
      return { data: PRODUCTS.filter((product) => slugs.includes(product.slug)) };
    }
    if (path.startsWith('/api/v1/admin/i18n/bundles')) return { data: { language: 'en', bundles: { core: {} } } };
    return { data: [] };
  });
  renderWithI18n(
    withSession(
      <EmailEditorPane data={{ root: { props: {} }, content: [] }} onChange={() => undefined} editorKey="pb3269" previewLanguage="en-US" />,
      { session: adminSession({ permissions: ['*'], preferredLanguage: 'en' }), presence: modulePresence({ present: ['transactional_emails'] }) },
    ),
    shippedCoreBundle('en'),
  );
  await screen.findByTestId('puck');
});

afterEach(() => {
  cleanup();
  get.mockReset();
  puckConfig = null;
});

type Props = Record<string, unknown>;
async function resolve(props: Props, last: Props | null, name = 'catalog.EmailProductCard'): Promise<Props> {
  const out = await puckConfig!.components[name]!.resolveData!({ props } as never, { lastData: last && { props: last }, changed: {} } as never);
  return (out as { props: Props }).props;
}

describe('the link of a product card (#3269)', () => {
  it('stores the product and no address, and another product takes the link along', async () => {
    const first = await resolve({ productSlug: 'drill', href: '' }, null);
    expect(first).toMatchObject({ productId: 'p1', href: '', hrefTyped: false });
    expect(await resolve({ ...first, productSlug: 'saw' }, first)).toMatchObject({ productId: 'p2', href: '' });
  });

  it('drops an address the builder stored before, when the e-mail is opened', async () => {
    expect(await resolve({ productSlug: 'drill', href: 'http://localhost:3000/p/drill' }, null)).toMatchObject({ href: '', hrefTyped: false });
  });

  it('keeps an address the author typed, even one of the product itself', async () => {
    const before = { productSlug: 'drill', href: '' };
    const typed = await resolve({ ...before, href: 'https://outlet.example/p/drill' }, before);
    expect(typed).toMatchObject({ href: 'https://outlet.example/p/drill', hrefTyped: true });
    expect(await resolve(typed, null)).toMatchObject({ href: 'https://outlet.example/p/drill', hrefTyped: true });
    expect(await resolve({ ...typed, href: '' }, typed)).toMatchObject({ href: '', hrefTyped: false });
    expect(await resolve({ productSlug: 'drill', href: 'https://shop.example/sale' }, null)).toMatchObject({ href: 'https://shop.example/sale' });
  });

  it('keeps the product of a card and a grid whose stored key is no longer found', async () => {
    const stored = { productSlug: 'old-key', productId: 'p1', href: '' };
    expect((await resolve(stored, null))['productId']).toBe('p1');
    expect((await resolve({ ...stored, productSlug: 'other' }, stored))['productId']).toBe('');
    const grid = await resolve({ productSlugs: ['old-key', 'saw'], items: [stored] }, null, 'catalog.EmailProductGrid');
    expect(grid['items']).toMatchObject([{ productId: 'p1', href: '' }, { productId: 'p2', href: '' }]);
  });

  it('takes no other product from a backend that does not know the read by stored keys', async () => {
    get.mockImplementation(async (path: string) => ({ data: path.startsWith('/api/v1/admin/catalog/products?') ? PRODUCTS : [] }));
    expect(await resolve({ productSlug: 'old-key', href: '' }, null)).toMatchObject({ productId: '', productSlug: 'old-key', title: 'old-key' });
    expect(await resolve({ productSlug: 'saw', href: '' }, null)).toMatchObject({ productId: 'p2', title: 'Saw' });
  });

  it('the preview still draws the button', () => {
    const data = { root: { props: {} }, content: [{ type: 'catalog.EmailProductCard', props: { id: 'a', productId: 'p1', productSlug: 'drill', href: '', ctaLabel: 'See the drill' } }] };
    expect(buildPreviewHtml(data as never, [], '', {})).toContain('See the drill');
  });
});
