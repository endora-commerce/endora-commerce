import { describe, expect, it } from 'vitest';
import {
  OverlayOverrideLoadError,
  loadOverlayOverrides,
  mergeOverlayOverrides,
  type OverlayOverrideSource,
} from './overlay-override-loader.js';

/**
 * Spec 206, T014 (FR-005, research R3.2) — overlay override files, layer 3.
 *
 * An overlay module declaring `manifest.i18n.overridesDir` ships
 * `<overridesDir>/<namespace>.<language>.json`: flat `key → string`, plural
 * groups as suffixed keys, instance scope only. `<namespace>` is a module id as
 * `translation_bundles` stores it (`_i18n`, never the client alias `core`) or
 * `storefront`; `<language>` is a translation language (a lower-case primary
 * subtag), including one no module ships.
 *
 * The loader is the sibling of `bundle-loader.ts` and takes the same
 * filesystem seams (`readFile`, `readDir`, `fileExists`) so this file needs no
 * disk. The merge is pure: overlays are applied in dependency order, ties by
 * id ascending, and **the overlay applied last wins** a key two overlays both
 * set — a dependent refines what it depends on. Every such key is returned as
 * a collision so the reconciler can report it at boot (the error-code
 * collision report is the precedent).
 */

const ROOT = '/deploy/backend/src/apps/acme/modules/acme_wording';

function fsOver(files: Record<string, string>): {
  readFile: (path: string) => string;
  readDir: (path: string) => string[];
  fileExists: (path: string) => boolean;
} {
  return {
    readFile: (path) => {
      const content = files[path];
      if (content === undefined) throw new Error(`ENOENT ${path}`);
      return content;
    },
    readDir: (path) =>
      Object.keys(files)
        .filter((file) => file.startsWith(`${path}/`))
        .map((file) => file.slice(path.length + 1)),
    fileExists: (path) => Object.keys(files).some((file) => file === path || file.startsWith(`${path}/`)),
  };
}

describe('loadOverlayOverrides — <namespace>.<language>.json', () => {
  it('reads every file into namespace → language → entries', () => {
    const loaded = loadOverlayOverrides(
      'acme_wording',
      ROOT,
      'i18n/overrides',
      fsOver({
        [`${ROOT}/i18n/overrides/orders.pl.json`]: JSON.stringify({ 'detail.title': 'Zlecenie' }),
        [`${ROOT}/i18n/overrides/orders.de.json`]: JSON.stringify({ 'detail.title': 'Auftrag' }),
        [`${ROOT}/i18n/overrides/_i18n.pl.json`]: JSON.stringify({ 'nav.home': 'Pulpit' }),
        [`${ROOT}/i18n/overrides/storefront.pl.json`]: JSON.stringify({ 'cart.title': 'Koszyk zakupowy' }),
        [`${ROOT}/i18n/overrides/README.md`]: '# not a bundle',
      }),
    );
    expect(loaded.overlayId).toBe('acme_wording');
    expect([...loaded.files.keys()].sort()).toEqual(['_i18n', 'orders', 'storefront']);
    expect(loaded.files.get('orders')?.get('pl')).toEqual({ 'detail.title': 'Zlecenie' });
    // A language no module ships is a translation language like any other.
    expect(loaded.files.get('orders')?.get('de')).toEqual({ 'detail.title': 'Auftrag' });
    expect(loaded.files.get('_i18n')?.get('pl')).toEqual({ 'nav.home': 'Pulpit' });
  });

  it('keeps plural groups as suffixed keys', () => {
    const loaded = loadOverlayOverrides(
      'acme_wording',
      ROOT,
      'overrides',
      fsOver({
        [`${ROOT}/overrides/carts.pl.json`]: JSON.stringify({
          'minicart.item_count.one': '{count} produkt',
          'minicart.item_count.few': '{count} produkty',
          'minicart.item_count.many': '{count} produktów',
          'minicart.item_count.other': '{count} produktu',
        }),
      }),
    );
    expect(Object.keys(loaded.files.get('carts')?.get('pl') ?? {}).sort()).toEqual([
      'minicart.item_count.few',
      'minicart.item_count.many',
      'minicart.item_count.one',
      'minicart.item_count.other',
    ]);
  });

  it('answers an empty set when the directory does not exist', () => {
    const loaded = loadOverlayOverrides('acme_wording', ROOT, 'overrides', fsOver({}));
    expect(loaded.files.size).toBe(0);
  });

  it.each([
    ['orders.json', 'no language segment'],
    ['orders.pl-PL.json', 'a region tag, not a primary subtag'],
    ['orders.PL.json', 'upper case'],
    ['orders.polish.json', 'not a language code'],
  ])('refuses %s (%s)', (file) => {
    expect(() =>
      loadOverlayOverrides('acme_wording', ROOT, 'overrides', fsOver({ [`${ROOT}/overrides/${file}`]: '{}' })),
    ).toThrow(OverlayOverrideLoadError);
  });

  it('refuses the client alias "core" as a namespace — the chrome bundle is "_i18n"', () => {
    expect(() =>
      loadOverlayOverrides('acme_wording', ROOT, 'overrides', fsOver({ [`${ROOT}/overrides/core.pl.json`]: '{}' })),
    ).toThrow(/_i18n/);
  });

  it('refuses a file that is not JSON, naming the overlay and the path', () => {
    try {
      loadOverlayOverrides('acme_wording', ROOT, 'overrides', fsOver({ [`${ROOT}/overrides/orders.pl.json`]: '{ nope' }));
      expect.unreachable('a malformed file must be refused');
    } catch (err) {
      expect(err).toBeInstanceOf(OverlayOverrideLoadError);
      expect((err as OverlayOverrideLoadError).reason).toBe('parse-failed');
      expect((err as OverlayOverrideLoadError).overlayId).toBe('acme_wording');
      expect((err as OverlayOverrideLoadError).path).toBe(`${ROOT}/overrides/orders.pl.json`);
    }
  });

  it('refuses a nested object or a non-string value', () => {
    for (const content of [{ detail: { title: 'x' } }, { 'detail.title': 3 }, { '': 'x' }]) {
      try {
        loadOverlayOverrides(
          'acme_wording',
          ROOT,
          'overrides',
          fsOver({ [`${ROOT}/overrides/orders.pl.json`]: JSON.stringify(content) }),
        );
        expect.unreachable('an invalid shape must be refused');
      } catch (err) {
        expect((err as OverlayOverrideLoadError).reason).toBe('invalid-shape');
      }
    }
  });
});

const source = (
  overlayId: string,
  dependencies: readonly string[],
  files: Record<string, Record<string, Record<string, string>>>,
): OverlayOverrideSource => ({
  overlayId,
  dependencies,
  files: new Map(
    Object.entries(files).map(([namespace, byLanguage]) => [namespace, new Map(Object.entries(byLanguage))]),
  ),
});

describe('mergeOverlayOverrides — two overlays, one key', () => {
  it('merges disjoint keys from several overlays with no collision', () => {
    const merged = mergeOverlayOverrides([
      source('ovl_a', [], { orders: { pl: { 'detail.title': 'A' } } }),
      source('ovl_b', [], { orders: { pl: { 'detail.status': 'B' } } }),
    ]);
    expect(merged.entries.get('pl')?.get('orders')).toEqual({ 'detail.title': 'A', 'detail.status': 'B' });
    expect(merged.owners.get('pl')?.get('orders')).toEqual({ 'detail.title': 'ovl_a', 'detail.status': 'ovl_b' });
    expect(merged.collisions).toEqual([]);
  });

  it('resolves unrelated overlays by id — the later id is applied last and wins — and reports it', () => {
    const merged = mergeOverlayOverrides([
      source('ovl_b', [], { orders: { pl: { 'detail.title': 'B' } } }),
      source('ovl_a', [], { orders: { pl: { 'detail.title': 'A' } } }),
    ]);
    expect(merged.entries.get('pl')?.get('orders')?.['detail.title']).toBe('B');
    expect(merged.owners.get('pl')?.get('orders')).toEqual({ 'detail.title': 'ovl_b' });
    expect(merged.collisions).toEqual([
      { namespace: 'orders', language: 'pl', key: 'detail.title', overlays: ['ovl_a', 'ovl_b'], winner: 'ovl_b' },
    ]);
  });

  it('resolves by dependency order before id — a dependent overlay wins over what it depends on', () => {
    // `ovl_a` depends on `ovl_z`, so `ovl_z` is applied first and `ovl_a`
    // after it, although `a` sorts before `z`.
    const merged = mergeOverlayOverrides([
      source('ovl_a', ['ovl_z'], { orders: { pl: { 'detail.title': 'A' } } }),
      source('ovl_z', [], { orders: { pl: { 'detail.title': 'Z' } } }),
    ]);
    expect(merged.entries.get('pl')?.get('orders')?.['detail.title']).toBe('A');
    expect(merged.owners.get('pl')?.get('orders')).toEqual({ 'detail.title': 'ovl_a' });
    expect(merged.collisions).toEqual([
      { namespace: 'orders', language: 'pl', key: 'detail.title', overlays: ['ovl_z', 'ovl_a'], winner: 'ovl_a' },
    ]);
  });

  it('does not report the same key in two languages as a collision', () => {
    const merged = mergeOverlayOverrides([
      source('ovl_a', [], { orders: { pl: { 'detail.title': 'A' } } }),
      source('ovl_b', [], { orders: { de: { 'detail.title': 'B' } } }),
    ]);
    expect(merged.collisions).toEqual([]);
    expect(merged.entries.get('de')?.get('orders')?.['detail.title']).toBe('B');
    expect(merged.owners.get('pl')?.get('orders')).toEqual({ 'detail.title': 'ovl_a' });
    expect(merged.owners.get('de')?.get('orders')).toEqual({ 'detail.title': 'ovl_b' });
  });

  it('answers an empty merge for no overlays', () => {
    const merged = mergeOverlayOverrides([]);
    expect(merged.entries.size).toBe(0);
    expect(merged.owners.size).toBe(0);
    expect(merged.collisions).toEqual([]);
  });
});
