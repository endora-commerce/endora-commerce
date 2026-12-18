import { describe, expect, it } from 'vitest';
import { PRODUCT_SUMMARY_MAX_LENGTH, productSummaryText } from '@endora-commerce/contracts';
import {
  mapAdminProductToCmsSummary,
  pickAdminLocalizedName,
  pickEmbedTree,
} from '../../../../packages/modules/cms/src/admin/components/admin-catalog-preview-map';

describe('pickAdminLocalizedName', () => {
  it('returns string names as-is', () => {
    expect(pickAdminLocalizedName('Widget', 'fallback', 'en-US')).toBe('Widget');
  });

  // Issue #2602 — the canvas names a category or a post in the language being edited,
  // not Polish first: exact tag, same primary language, English, then any name.
  it('names the record in the edited language', () => {
    const name = { 'en-US': 'Tools', 'pl-PL': 'Narzędzia', 'de-DE': 'Werkzeuge' };
    expect(pickAdminLocalizedName(name, 'x', 'en-US')).toBe('Tools');
    expect(pickAdminLocalizedName(name, 'x', 'pl-PL')).toBe('Narzędzia');
    expect(pickAdminLocalizedName(name, 'x', 'de')).toBe('Werkzeuge');
  });

  it('falls back to English, then to any name, then to the fallback', () => {
    expect(pickAdminLocalizedName({ 'en-US': 'Tools', 'pl-PL': 'Narzędzia' }, 'x', 'de-DE')).toBe('Tools');
    expect(pickAdminLocalizedName({ 'pl-PL': 'Narzędzia' }, 'x', 'de-DE')).toBe('Narzędzia');
    expect(pickAdminLocalizedName({}, 'tools', 'de-DE')).toBe('tools');
  });
});

// Issue #2602 — an embedded block's or template's canvas preview draws the tree of the
// language being edited, not the Polish one.
describe('pickEmbedTree', () => {
  const en = { content: [{ type: 'Heading', props: { text: 'Hello' } }] };
  const pl = { content: [{ type: 'Heading', props: { text: 'Cześć' } }] };
  const de = { content: [{ type: 'Heading', props: { text: 'Hallo' } }] };

  it('draws the tree of the edited language', () => {
    expect(pickEmbedTree({ 'pl-PL': pl, 'en-US': en, 'de-DE': de }, 'en-US')).toBe(en);
    expect(pickEmbedTree({ 'pl-PL': pl, 'en-US': en, 'de-DE': de }, 'de')).toBe(de);
    expect(pickEmbedTree({ 'pl-PL': pl, 'en-US': en }, 'pl-PL')).toBe(pl);
  });

  it('falls back to English, then to any tree, then to none', () => {
    expect(pickEmbedTree({ 'pl-PL': pl, 'en-US': en }, 'de-DE')).toBe(en);
    expect(pickEmbedTree({ 'pl-PL': pl }, 'de-DE')).toBe(pl);
    expect(pickEmbedTree({ 'de-DE': null, 'pl-PL': pl }, 'de-DE')).toBe(pl);
    expect(pickEmbedTree({}, 'de-DE')).toBeNull();
  });
});

// Feature 174 (FR-031, `contracts/readers.md` §1) — the admin catalogue answers a product's Global
// name and description as strings; the preview card shows them as they are.
describe('mapAdminProductToCmsSummary', () => {
  it('maps admin product fields for CMS preview cards', () => {
    const summary = mapAdminProductToCmsSummary({
      id: '1',
      slug: 'sku-1',
      name: 'Produkt',
      sku: 'SKU-1',
    });
    expect(summary).toEqual({
      id: '1',
      slug: 'sku-1',
      name: 'Produkt',
      sku: 'SKU-1',
      primaryAssetUrl: null,
      price: null,
      stockLevel: null,
      summary: null,
    });
  });

  it('falls back to the slug when the Global name is empty', () => {
    expect(mapAdminProductToCmsSummary({ id: '1', slug: 'sku-1', name: '', sku: 'SKU-1' }).name).toBe('sku-1');
  });

  // Feature 163, T196: the editor's preview cards show the summary the storefront's do —
  // the description's plain text, cut at a word boundary.
  it('derives the card summary from the Global description, as the storefront does', () => {
    const description = '<p>Lity <strong>dąb</strong> &amp; stal.</p>';
    expect(mapAdminProductToCmsSummary({ id: '1', slug: 's', name: 'P', sku: 'S', description }).summary).toBe(
      productSummaryText(description),
    );
    expect(mapAdminProductToCmsSummary({ id: '1', slug: 's', name: 'P', sku: 'S', description }).summary).toBe('Lity dąb & stal.');
    expect(mapAdminProductToCmsSummary({ id: '1', slug: 's', name: 'P', sku: 'S', description: 'x '.repeat(200) }).summary!.length).toBeLessThanOrEqual(
      PRODUCT_SUMMARY_MAX_LENGTH,
    );
    expect(mapAdminProductToCmsSummary({ id: '1', slug: 's', name: 'P', sku: 'S', description: null }).summary).toBeNull();
  });
});
