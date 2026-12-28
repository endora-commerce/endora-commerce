// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { Render, type Config, type Data } from '@puckeditor/core';
import { BlockRenderEnvironmentProvider } from '@endora-commerce/page-builder-core/contributions';
import { describe, expect, it, vi } from 'vitest';
import { defaultPageBuilderConfig } from '../../index.js';
import { blockDataKey, categorySelectionDataRequest, type BlockData } from '../../utils/block-data.js';
import { filterCategories } from '../../utils/catalog-fetch.js';
import type { CmsCategoryNode } from '../../schema/catalog-types.js';
import { CatalogPreviewProvider } from '../catalog-preview-context.js';
import { CmsRenderProvider } from '../render-context.js';

vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

/**
 * Feature 214 (T032; FR-011) — the category blocks link each category on the `urlKey` the
 * catalogue tree answers (its effective key at the page's channel and language), built with
 * `categoryLogicalPath`, not on its Global key; a tree from a backend that predates `urlKey` still
 * links on the Global key. Selection by stored Global keys (`categorySlugs`, `parentSlug`) is
 * unchanged.
 */

const config = defaultPageBuilderConfig as Config;
const defaultsOf = (type: string) => (config.components[type]?.defaultProps ?? {}) as Record<string, unknown>;

const TREE: CmsCategoryNode[] = [
  {
    id: 'c-1',
    name: 'Wiertarki',
    slug: 'drills',
    urlKey: 'wiertarki',
    sortOrder: 0,
    productCount: 3,
    children: [{ id: 'c-2', name: 'Udarowe', slug: 'impact', urlKey: 'udarowe wiertarki', sortOrder: 0, productCount: 1, children: [] }],
  },
  // An older backend: no `urlKey`.
  { id: 'c-3', name: 'Piły', slug: 'saws', sortOrder: 1, productCount: 2, children: [] },
];

function render(type: string): string {
  const request = categorySelectionDataRequest({ selectionMode: 'all', categorySlugs: [], parentSlug: '', maxDepth: undefined });
  const data: BlockData = { [blockDataKey(request)]: filterCategories(TREE, { selectionMode: 'all' }) };
  const content = [{ type, props: { ...defaultsOf(type), id: `${type}-1`, selectionMode: 'all' } }] as Data['content'];
  const wrap = (children: ReactNode): string =>
    renderToString(
      <BlockRenderEnvironmentProvider value={{ language: 'en', preview: false }}>
        <CmsRenderProvider embeds={{ blocks: {}, templates: {} }} assets={{}} mediaBaseUrl="https://api.example.com">
          <CatalogPreviewProvider data={data}>{children}</CatalogPreviewProvider>
        </CmsRenderProvider>
      </BlockRenderEnvironmentProvider>,
    );
  return wrap(<Render config={config} data={{ root: { props: {} }, content }} />);
}

describe('category blocks link on the tree\'s urlKey (feature 214)', () => {
  it('filterCategories carries each node\'s urlKey', () => {
    expect(filterCategories(TREE, { selectionMode: 'all' })).toEqual([
      { slug: 'drills', urlKey: 'wiertarki', name: 'Wiertarki', productCount: 3, depth: 0 },
      { slug: 'impact', urlKey: 'udarowe wiertarki', name: 'Udarowe', productCount: 1, depth: 1 },
      { slug: 'saws', name: 'Piły', productCount: 2, depth: 0 },
    ]);
    // Manual selection still matches the stored Global keys.
    expect(filterCategories(TREE, { selectionMode: 'manual', categorySlugs: ['impact'] }).map((c) => c.urlKey)).toEqual(['udarowe wiertarki']);
  });

  it.each(['catalog.CategoryList', 'catalog.CategoryGrid'])('%s links on categoryLogicalPath(urlKey), falling back to the Global key', (type) => {
    const html = render(type);
    expect(html).toContain('href="/c/wiertarki"');
    expect(html).toContain('href="/c/udarowe%20wiertarki"');
    expect(html).toContain('href="/c/saws"');
    expect(html).not.toContain('href="/c/drills"');
    expect(html).not.toContain('href="/c/impact"');
  });
});
