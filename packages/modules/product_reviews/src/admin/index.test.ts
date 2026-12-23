import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RECORD_TAB_HOSTS } from '@endora-commerce/contracts';
import { manifest } from '../manifest.js';
import { contributions } from './index.js';

/**
 * `product_reviews`' admin **declaration** (`specs/215-product-reviews/contracts/admin-surfaces.md`
 * §1–§2, T056, T057, T059).
 *
 * Answerable with no DOM — the entry file is data — so it runs under this package's
 * `environment: 'node'` configuration. How the screens behave is the host's
 * `admin/test/modules/product_reviews/`.
 */

const ADMIN_ROOT = new URL('./', import.meta.url);
const I18N_ROOT = new URL('../../i18n/', import.meta.url);

function bundle(language: 'en' | 'pl'): Record<string, string> {
  return JSON.parse(readFileSync(new URL(`${language}.json`, I18N_ROOT), 'utf8')) as Record<string, string>;
}

describe('product_reviews admin contributions', () => {
  it('declares the queue and the reported reviews, both on product_reviews:read, the queue as the landing', () => {
    expect((contributions.routes ?? []).map((route) => [route.path, route.requiredPermission])).toEqual([
      ['/product-reviews', 'product_reviews:read'],
      ['/product-reviews/reported', 'product_reviews:read'],
    ]);
    expect((contributions.routes ?? []).filter((route) => route.index).map((route) => route.path)).toEqual(['/product-reviews']);
  });

  it('contributes every screen and tab as a dynamic-import factory', () => {
    for (const route of contributions.routes ?? []) expect(typeof route.component, route.path).toBe('function');
    const entry = readFileSync(new URL('index.ts', ADMIN_ROOT), 'utf8');
    expect(entry).not.toMatch(/^import .* from '\.\/(pages|components|zones)\//m);
  });

  it('puts "Reviews" and "Reported reviews" in the catalog section', () => {
    expect((contributions.nav ?? []).map((row) => [row.to, row.labelKey, row.section, row.requiredPermission, row.icon])).toEqual([
      ['/product-reviews', 'nav.productReviews.label', 'catalog', 'product_reviews:read', 'Star'],
      ['/product-reviews/reported', 'nav.reportedProductReviews.label', 'catalog', 'product_reviews:read', 'Flag'],
    ]);
  });

  it('adds a Reviews tab to the product editor and the customer detail, after their own tabs (FR-026)', () => {
    const tabs = (contributions.zones ?? []).map((zone) => ({
      zone: zone.zone,
      id: zone.tab?.id,
      labelKey: zone.tab?.labelKey,
      weight: zone.weight,
      requiredPermission: zone.requiredPermission,
    }));
    expect(tabs).toEqual([
      { zone: 'product.editor.tabs', id: 'product_reviews.reviews', labelKey: 'tabs.reviews.label', weight: 500, requiredPermission: 'product_reviews:read' },
      { zone: 'customer.detail.tabs', id: 'product_reviews.reviews', labelKey: 'tabs.reviews.label', weight: 500, requiredPermission: 'product_reviews:read' },
    ]);
    for (const zone of contributions.zones ?? []) {
      expect(typeof zone.component).toBe('function');
      // A contributed id never takes a host's own (RT7).
      const host = RECORD_TAB_HOSTS[zone.zone as keyof typeof RECORD_TAB_HOSTS];
      expect(host.reservedIds).not.toContain(zone.tab?.id);
    }
  });

  it('gates every route, nav row and tab on a code its manifest declares', () => {
    const declared = new Set((manifest.permissions ?? []).map((permission) => permission.code));
    for (const route of contributions.routes ?? []) expect(declared.has(String(route.requiredPermission))).toBe(true);
    for (const row of contributions.nav ?? []) expect(declared.has(String(row.requiredPermission))).toBe(true);
    for (const zone of contributions.zones ?? []) expect(declared.has(String(zone.requiredPermission))).toBe(true);
  });

  it('has a palette action for each sidebar destination, with Polish search words (Principle XVI)', () => {
    expect((manifest.actions ?? []).map((action) => [action.id, action.targetRoute, action.requiredPermission, action.icon])).toEqual([
      ['open-product-reviews', '/product-reviews', 'product_reviews:read', 'Star'],
      ['open-reported-product-reviews', '/product-reviews/reported', 'product_reviews:read', 'Flag'],
    ]);
    const pl = bundle('pl');
    for (const action of manifest.actions ?? []) {
      expect(action.keywordsKey, action.id).toBeTruthy();
      expect(pl[action.keywordsKey!], action.id).toMatch(/opinie/);
    }
  });

  /** Each palette action opens a screen this layer ships, on the code that screen enforces. */
  it('declares a palette action only for an admin screen it ships, on the code that screen enforces', () => {
    const screens = new Map((contributions.routes ?? []).map((route) => [route.path, route.requiredPermission]));
    expect((manifest.actions ?? []).length).toBeGreaterThan(0);
    for (const action of manifest.actions ?? []) {
      expect(screens.has(action.targetRoute), action.id).toBe(true);
      expect(action.requiredPermission, action.id).toBe(screens.get(action.targetRoute));
    }
  });

  it('labels every nav row, tab and action in both shipped languages, and ships the same keys in both', () => {
    for (const language of ['en', 'pl'] as const) {
      const shipped = bundle(language);
      for (const row of contributions.nav ?? []) expect(shipped[row.labelKey], `${language}: ${row.labelKey}`).toBeTruthy();
      for (const zone of contributions.zones ?? []) expect(shipped[zone.tab!.labelKey], `${language}: tab`).toBeTruthy();
      for (const action of manifest.actions ?? []) {
        for (const key of [action.labelKey, action.descriptionKey, action.keywordsKey]) {
          expect(shipped[key!], `${language}: ${key}`).toBeTruthy();
        }
      }
    }
    expect(Object.keys(bundle('pl')).sort()).toEqual(Object.keys(bundle('en')).sort());
  });

  it('no longer says anywhere that there is no admin screen', () => {
    for (const language of ['en', 'pl'] as const) {
      expect(bundle(language)['module.description']).not.toMatch(/no admin screen|nie ma jeszcze ekranu/);
    }
    expect(manifest.description).not.toMatch(/no admin screen/);
  });
});
