// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToString } from 'react-dom/server';
import { Render, type Config, type Data } from '@puckeditor/core';
import { describe, expect, it, vi } from 'vitest';
import { defaultPageBuilderConfig } from '../index.js';
import { blockDataKey, blockDataRequestOf, type BlockData } from '../utils/block-data.js';
import { CatalogPreviewProvider } from './catalog-preview-context.js';
import { CmsRenderProvider } from './render-context.js';
import { productListingLook } from './catalog/product-listing-parts.js';

// Puck's drag-and-drop layer observes element sizes when it is imported; jsdom has no ResizeObserver.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

/**
 * `specs/198-product-card-look/` — the product listing card gains the post
 * card's look options (T189) under the same names, plus the name's line height
 * and the description's tone. Written on the listing's root as classes and
 * custom properties (research D-1); unset, today's markup.
 */

const config = defaultPageBuilderConfig as Config;
const LISTINGS = ['catalog.ProductGrid', 'catalog.ProductSlider'] as const;
type Listing = (typeof LISTINGS)[number];
const PRODUCTS = [
  { id: 'p1', slug: 'oak-shelf', name: 'Oak shelf', sku: 'OAK-1', primaryAssetUrl: '/oak.jpg', price: null, stockLevel: null, summary: 'Solid oak.' },
  { id: 'p2', slug: 'ash-desk', name: 'Ash desk', sku: 'ASH-2', primaryAssetUrl: null, price: null, stockLevel: null, summary: 'Solid ash.' },
];

function html(type: Listing, props: Record<string, unknown>): string {
  const defaults = (config.components[type]?.defaultProps ?? {}) as Record<string, unknown>;
  const node = { type, props: { ...defaults, id: `${type}-1`, source: 'manual', productSlugs: ['oak-shelf', 'ash-desk'], ...props } };
  const request = blockDataRequestOf(type, node.props)!;
  const data: BlockData = { [blockDataKey(request)]: PRODUCTS as never };
  return renderToString(
    <CmsRenderProvider embeds={{ blocks: {}, templates: {} }} mediaBaseUrl="https://api.example.com">
      <CatalogPreviewProvider data={data}>
        <Render config={config} data={{ root: { props: {} }, content: [node] as Data['content'] }} />
      </CatalogPreviewProvider>
    </CmsRenderProvider>,
  );
}

function dom(type: Listing, props: Record<string, unknown>): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html(type, props);
  return host;
}

function root(host: HTMLElement): HTMLElement {
  const found = host.querySelector<HTMLElement>('.cmsc-pb-product-listing');
  if (!found) throw new Error(`no listing root:\n${host.innerHTML}`);
  return found;
}

async function fieldKeys(type: Listing, props: Record<string, unknown>): Promise<string[]> {
  const component = config.components[type]!;
  const fields = component.fields as Record<string, unknown>;
  const resolved = await component.resolveFields!(
    { props: { ...(component.defaultProps ?? {}), id: 'b-1', ...props } } as never,
    { fields, lastFields: fields, changed: {}, lastData: null, metadata: {}, appState: {}, parent: null } as never,
  );
  return Object.keys(resolved);
}

describe('productListingLook (FR-001–004, 007, 015)', () => {
  it('writes nothing when nothing is chosen', () => {
    expect(productListingLook({}, null)).toEqual({ classes: [], vars: {} });
    expect(productListingLook({ cardSummaryTone: 'muted', readMoreAlign: 'start', hoverZoom: false }, null)).toEqual({ classes: [], vars: {} });
  });

  it('writes the corners, the zoom and the description tone', () => {
    const look = productListingLook({ cardRadius: 'none', hoverZoom: true, cardSummaryTone: 'text', readMoreAlign: 'end' }, null);
    expect(look.vars['--cmsc-product-card-radius']).toBe('0px');
    expect(look.classes).toEqual(
      expect.arrayContaining([
        'cmsc-pb-product-listing--radius',
        'cmsc-pb-product-listing--zoom',
        'cmsc-pb-product-listing--summary-text',
        'cmsc-pb-product-listing--more-end',
      ]),
    );
  });

  it('writes the image ratio per breakpoint published, and the previewed one in the editor', () => {
    const published = productListingLook({ imageRatio: { base: '70:100', tablet: '1:1' } }, null);
    expect(published.classes).toContain('cmsc-pb-product-listing--ratio');
    expect(published.vars).toMatchObject({
      '--cmsc-product-ratio': '70 / 100',
      '--cmsc-product-ratio-md': '1 / 1',
      '--cmsc-product-ratio-lg': '1 / 1',
    });
    const editor = productListingLook({ imageRatio: { base: '70:100', tablet: '1:1' } }, 'mobile');
    expect(editor.vars).toEqual({ '--cmsc-product-ratio': '70 / 100' });
  });

  it('ignores a ratio that is not an aspect', () => {
    expect(productListingLook({ imageRatio: 'banana' }, null)).toEqual({ classes: [], vars: {} });
  });

  it('writes the card and text padding per breakpoint, only for breakpoints that hold one', () => {
    const look = productListingLook(
      { cardPadding: 'custom', cardPaddingPx: 12, cardTextPadding: { tablet: 'custom' } as never, cardTextPaddingPx: { tablet: 16 } as never },
      null,
    );
    expect(look.classes).toEqual(expect.arrayContaining(['cmsc-pb-product-listing--card-pad', 'cmsc-pb-product-listing--text-pad']));
    expect(look.vars['--cmsc-product-card-pad']).toBe('12px');
    // Below the tablet the text padding stays the card style's own: no value is written there.
    expect(look.vars['--cmsc-product-text-pad']).toBeUndefined();
    expect(look.vars['--cmsc-product-text-pad-md']).toBe('16px');
    expect(look.vars['--cmsc-product-text-pad-lg']).toBe('16px');
  });

  it.each(LISTINGS)('%s renders today\'s markup with nothing chosen', (type) => {
    const out = html(type, { cardVariant: 'showcase' });
    expect(out).not.toContain('cmsc-pb-product-listing');
    expect(out).not.toContain('--cmsc-product');
  });

  it.each(LISTINGS)('%s writes the look on its root', (type) => {
    const host = dom(type, { cardRadius: 'large', hoverZoom: true, imageRatio: '4:3' });
    const el = root(host);
    expect(el.classList.contains('cmsc-pb-product-listing--zoom')).toBe(true);
    expect(el.style.getPropertyValue('--cmsc-product-card-radius')).toBe('16px');
    expect(el.style.getPropertyValue('--cmsc-product-ratio')).toBe('4 / 3');
    // The image stays inset: the card's own ratio class and image are untouched.
    expect(host.querySelector('.cmsc-pb-product-card__media img')?.getAttribute('style') ?? '').not.toContain('max-width:100%');
  });
});

describe('the product name size and line height (FR-005)', () => {
  it.each(LISTINGS)('%s writes the name size per breakpoint', (type) => {
    const host = dom(type, { cardTitleSize: 'custom', cardTitleSizePx: { base: 20, desktop: 24 } });
    const name = host.querySelector<HTMLElement>('.cmsc-pb-product-card__name')!;
    expect(name.classList.contains('cmsc-pb-ts-size')).toBe(true);
    expect(name.style.getPropertyValue('--pb-ts-size')).toBe('20px');
    expect(name.style.getPropertyValue('--pb-ts-size-lg')).toBe('24px');
  });

  it.each(LISTINGS)('%s writes the line height with a Custom size only', (type) => {
    const custom = dom(type, { cardTitleSize: 'custom', cardTitleSizePx: 24, cardTitleLineHeight: 1.2 });
    expect(custom.querySelector<HTMLElement>('.cmsc-pb-product-card__name')!.style.lineHeight).toBe('1.2');
    const unset = dom(type, { cardTitleLineHeight: 1.2 });
    expect(unset.querySelector<HTMLElement>('.cmsc-pb-product-card__name')!.getAttribute('style')).toBeNull();
  });

  it.each(LISTINGS)('%s keeps the chosen weight with a size', (type) => {
    const host = dom(type, { cardTitleSize: 'custom', cardTitleSizePx: 24, cardTitleWeight: 700 });
    expect(host.querySelector<HTMLElement>('.cmsc-pb-product-card__name')!.style.fontWeight).toBe('700');
  });

  it.each(LISTINGS)('%s keeps today\'s weight-only markup', (type) => {
    const host = dom(type, { cardTitleWeight: 700 });
    expect(host.querySelector<HTMLElement>('.cmsc-pb-product-card__name')!.getAttribute('style')).toBe('font-weight:700');
  });
});

describe('the showcase card link (FR-006)', () => {
  it.each(LISTINGS)('%s draws the icon after the label, with the weight, and keeps the accessible name', (type) => {
    const host = dom(type, { cardVariant: 'showcase', ctaLabel: 'More', readMoreIcon: 'plus', readMoreWeight: 500 });
    const more = host.querySelector<HTMLElement>('.cmsc-pb-product-card__more')!;
    expect(more.classList.contains('cmsc-pb-product-card__more--icon')).toBe(true);
    expect(more.firstChild?.textContent).toBe('More');
    expect(more.lastElementChild?.tagName.toLowerCase()).toBe('svg');
    expect(more.lastElementChild?.getAttribute('aria-hidden')).toBe('true');
    expect(more.style.fontWeight).toBe('500');
    expect(more.getAttribute('aria-label')).toBe('More: Oak shelf');
  });

  it.each(LISTINGS)('%s draws no icon unset', (type) => {
    const host = dom(type, { cardVariant: 'showcase' });
    const more = host.querySelector<HTMLElement>('.cmsc-pb-product-card__more')!;
    expect(more.querySelector('svg')).toBeNull();
    expect(more.getAttribute('style')).toBeNull();
  });
});

describe('the fields the editor offers (FR-008, FR-009, SC-005)', () => {
  const SHOWCASE_ONLY = ['readMoreAlign', 'readMoreIcon', 'readMoreWeight'];

  it.each(LISTINGS)('%s offers the link options on the showcase style only', async (type) => {
    const showcase = await fieldKeys(type, { cardVariant: 'showcase' });
    for (const key of SHOWCASE_ONLY) expect(showcase).toContain(key);
    const card = await fieldKeys(type, { cardVariant: 'default' });
    for (const key of SHOWCASE_ONLY) expect(card).not.toContain(key);
  });

  it.each(LISTINGS)('%s offers the px and line-height fields with Custom only', async (type) => {
    const unset = await fieldKeys(type, {});
    for (const key of ['cardTitleSizePx', 'cardTitleLineHeight', 'cardPaddingPx', 'cardTextPaddingPx']) expect(unset).not.toContain(key);
    for (const key of ['cardRadius', 'imageRatio', 'hoverZoom', 'cardTitleSize', 'cardPadding', 'cardTextPadding']) expect(unset).toContain(key);
    const custom = await fieldKeys(type, { cardTitleSize: 'custom', cardPadding: 'custom', cardTextPadding: { desktop: 'custom' } });
    for (const key of ['cardTitleSizePx', 'cardTitleLineHeight', 'cardPaddingPx', 'cardTextPaddingPx']) expect(custom).toContain(key);
  });

  it.each(LISTINGS)('%s offers the description tone only when the card shows the description', async (type) => {
    expect(await fieldKeys(type, { cardVariant: 'showcase' })).toContain('cardSummaryTone');
    expect(await fieldKeys(type, { cardVariant: 'default', cardTextLine: 'summary' })).toContain('cardSummaryTone');
    expect(await fieldKeys(type, { cardVariant: 'default' })).not.toContain('cardSummaryTone');
    expect(await fieldKeys(type, { cardVariant: 'showcase', cardTextLine: 'sku' })).not.toContain('cardSummaryTone');
  });

  it.each(LISTINGS)('%s shares the post card\'s labels and values', (type) => {
    const shared = ['cardRadius', 'imageRatio', 'hoverZoom', 'cardTitleSize', 'cardTitleSizePx', 'readMoreIcon', 'readMoreAlign', 'readMoreWeight', 'cardPadding', 'cardPaddingPx', 'cardTextPadding', 'cardTextPaddingPx'];
    const pick = (field: unknown): unknown => {
      const { label, type: kind, options, min, max } = field as Record<string, unknown>;
      return { label, kind, options, min, max };
    };
    const posts = config.components['blog.LatestPosts']!.fields as Record<string, unknown>;
    const listing = config.components[type]!.fields as Record<string, unknown>;
    for (const key of shared) expect([key, pick(listing[key])]).toEqual([key, pick(posts[key])]);
  });

  it.each(LISTINGS)('%s adds nothing to its default props', (type) => {
    const defaults = config.components[type]!.defaultProps as Record<string, unknown>;
    for (const key of ['cardRadius', 'imageRatio', 'hoverZoom', 'cardTitleSize', 'readMoreIcon', 'cardPadding', 'cardTextPadding', 'cardSummaryTone']) {
      expect(defaults[key]).toBeUndefined();
    }
  });
});

describe('the showcase card has no corner of its own (#2279 follow-up)', () => {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../styles/cms-components.css'), 'utf8').replace(/\s+/g, '');

  it('does not round or clip the showcase card itself, so "Corners: none" leaves the image frame square', () => {
    // The card has no background or border: the corner belongs to the image frame alone,
    // and a divider line under the card keeps square ends.
    expect(css).toContain('.cmsc-pb-product-card--showcase{border:0;border-radius:0;background:transparent;}');
  });
});
