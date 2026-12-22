import { describe, expect, it } from 'vitest';
// @ts-expect-error -- Vite's `?raw` suffix: this package type-checks with no Node or DOM types,
// so the source is read through the test runner rather than `node:fs`.
import rawSource from './storefront-address.ts?raw';
import { LOCAL_DEVELOPMENT_STOREFRONT, pickStorefrontAddress, storefrontOriginOf } from './storefront-address.js';

/**
 * `specs/213-url-redirects/` T102a (research R-9, review 17) — the two pure helpers `seo`'s
 * crawler-file preview and storefront address service share with the redirect tester. Values come
 * in as arguments; the file reads no environment, no setting and no network.
 */

describe('storefrontOriginOf', () => {
  it('answers the origin only: scheme, host and port', () => {
    expect(storefrontOriginOf('https://shop.example.com')).toBe('https://shop.example.com');
    expect(storefrontOriginOf('https://shop.example.com/en/some/path?x=1#top')).toBe('https://shop.example.com');
    expect(storefrontOriginOf('http://localhost:3000/')).toBe('http://localhost:3000');
    expect(storefrontOriginOf('  https://shop.example.com:8443/a  ')).toBe('https://shop.example.com:8443');
  });

  it('answers null for an address carrying credentials', () => {
    expect(storefrontOriginOf('https://user:secret@shop.example.com')).toBeNull();
    expect(storefrontOriginOf('https://user@shop.example.com')).toBeNull();
  });

  it('answers null for a scheme other than http(s) and for what is not an address', () => {
    expect(storefrontOriginOf('ftp://shop.example.com')).toBeNull();
    expect(storefrontOriginOf('file:///etc/hosts')).toBeNull();
    expect(storefrontOriginOf('javascript:alert(1)')).toBeNull();
    expect(storefrontOriginOf('shop.example.com')).toBeNull();
    expect(storefrontOriginOf('')).toBeNull();
    expect(storefrontOriginOf('   ')).toBeNull();
  });
});

describe('pickStorefrontAddress', () => {
  it('takes the setting first and names the rung', () => {
    expect(pickStorefrontAddress({ setting: ' https://a.example ', env: 'https://b.example' })).toEqual({ url: 'https://a.example', source: 'setting' });
  });

  it('takes the environment value when the setting is empty or absent', () => {
    for (const setting of [undefined, null, '', '   ']) {
      expect(pickStorefrontAddress({ setting, env: ' https://b.example ' })).toEqual({ url: 'https://b.example', source: 'env' });
    }
  });

  it('falls back when neither is configured, to the given fallback or the local development storefront', () => {
    expect(pickStorefrontAddress({ setting: '', env: undefined })).toEqual({ url: LOCAL_DEVELOPMENT_STOREFRONT, source: 'fallback' });
    expect(pickStorefrontAddress({ setting: null, env: '  ', fallback: 'https://c.example' })).toEqual({ url: 'https://c.example', source: 'fallback' });
    expect(LOCAL_DEVELOPMENT_STOREFRONT).toBe('http://localhost:3000');
  });

  it('keeps a configured value as configured, untouched beyond the trim', () => {
    expect(pickStorefrontAddress({ setting: 'https://user:pw@a.example/x?y', env: undefined })).toEqual({
      url: 'https://user:pw@a.example/x?y',
      source: 'setting',
    });
  });
});

describe('storefront-address.ts is pure (review 17)', () => {
  const source = rawSource as string;
  /** The source with comments removed, so prose about `process` does not count. */
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('reads the file it checks', () => {
    expect(code).toContain('export function pickStorefrontAddress');
  });

  it.each([
    ['process', /\bprocess\b/],
    ['fetch', /\bfetch\b/],
    ['a node: module', /['"]node:/],
    ['@endora-commerce/platform', /@endora-commerce\/platform/],
  ])('references no %s', (_name, pattern) => {
    expect(code).not.toMatch(pattern);
  });
});
