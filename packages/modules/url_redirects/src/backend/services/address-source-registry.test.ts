import { describe, expect, it } from 'vitest';
import type { UrlAddressSource } from '@endora-commerce/contracts';
import { UrlAddressSourceRegistry } from './address-source-registry.js';

/**
 * `specs/213-url-redirects/` T023 — the generic seam every entity type registers through
 * (research R-19, `contracts/events-and-ports.md` §3).
 */

function source(entityType: string, overrides: Partial<UrlAddressSource> = {}): UrlAddressSource {
  return {
    entityType,
    changeEvents: [],
    tracksMoves: false,
    compileAddresses: async () => new Map(),
    visibleAddress: async () => null,
    classifyPaths: async () => new Map(),
    resolveKeys: async () => new Map(),
    visibleToAdmin: async () => new Set(),
    missing: async () => new Set(),
    formerAddresses: async () => ({ items: [], next: null }),
    ...overrides,
  };
}

describe('UrlAddressSourceRegistry (213 T023)', () => {
  it('registers a source and looks it up by entity type with its contributor', () => {
    const registry = new UrlAddressSourceRegistry();
    registry.register(source('product'), 'catalog');
    const entry = registry.lookup('product');
    expect(entry?.contributorModuleId).toBe('catalog');
    expect(entry?.source.entityType).toBe('product');
    expect(registry.isKnown('product')).toBe(true);
    expect(registry.isKnown('cms_page')).toBe(false);
    expect(registry.lookup('cms_page')).toBeNull();
  });

  it('refuses a tracksMoves source without both tracking methods', () => {
    const registry = new UrlAddressSourceRegistry();
    expect(() => registry.register(source('category', { tracksMoves: true }), 'catalog')).toThrow(/addressesOf/);
    expect(() =>
      registry.register(source('category', { tracksMoves: true, addressesOf: async () => [] }), 'catalog'),
    ).toThrow(/listAddresses/);
    registry.register(
      source('category', { tracksMoves: true, addressesOf: async () => [], listAddresses: async () => ({ items: [], next: null }) }),
      'catalog',
    );
    expect(registry.isKnown('category')).toBe(true);
  });

  it('refuses a second source for one entity type', () => {
    const registry = new UrlAddressSourceRegistry();
    registry.register(source('product'), 'catalog');
    expect(() => registry.register(source('product'), 'other')).toThrow(/already/);
  });

  it('enumerates only sources whose contributor is effectively present; an absent owner makes its type unknown', () => {
    const present = new Set(['catalog']);
    const registry = new UrlAddressSourceRegistry((moduleId) => present.has(moduleId));
    registry.register(source('product'), 'catalog');
    registry.register(source('cms_page'), 'cms');
    expect(registry.list().map((entry) => [entry.source.entityType, entry.contributorModuleId])).toEqual([['product', 'catalog']]);
    expect(registry.isKnown('cms_page')).toBe(false);
    expect(registry.lookup('cms_page')).toBeNull();
    present.add('cms');
    expect(registry.isKnown('cms_page')).toBe(true);
    expect(registry.list().map((entry) => entry.source.entityType)).toEqual(['cms_page', 'product']);
  });
});
