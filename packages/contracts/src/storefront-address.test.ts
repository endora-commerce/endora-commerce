import { describe, expect, it } from 'vitest';
// @ts-expect-error -- Vite's `?raw` suffix: this package type-checks with no Node or DOM types,
// so the source is read through the test runner rather than `node:fs`.
import rawSource from './storefront-address.ts?raw';
import {
  LOCAL_DEVELOPMENT_STOREFRONT,
  configuredStorefrontAddress,
  configuredStorefrontOrigin,
  pickStorefrontAddress,
  storefrontLinkBaseOf,
  storefrontOriginOf,
} from './storefront-address.js';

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

describe('configuredStorefrontOrigin', () => {
  it("answers the origin of the channel's setting, stripped of its path, query and fragment", () => {
    expect(configuredStorefrontOrigin({ setting: 'https://vip.example.com/pl/shop?x=1#top', env: undefined })).toBe(
      'https://vip.example.com',
    );
    expect(configuredStorefrontOrigin({ setting: ' http://vip.localhost:3000/ ', env: undefined })).toBe(
      'http://vip.localhost:3000',
    );
  });

  it('takes the setting over the environment value', () => {
    expect(configuredStorefrontOrigin({ setting: 'https://a.example/x', env: 'https://b.example' })).toBe('https://a.example');
  });

  it('takes the origin of the environment value when the setting is blank or absent', () => {
    for (const setting of [undefined, null, '', '   ']) {
      expect(configuredStorefrontOrigin({ setting, env: ' https://b.example:8443/base ' })).toBe('https://b.example:8443');
    }
  });

  it('answers null when neither is configured: never the local development fallback', () => {
    expect(configuredStorefrontOrigin({ setting: undefined, env: undefined })).toBeNull();
    expect(configuredStorefrontOrigin({ setting: ' ', env: '' })).toBeNull();
  });

  it('answers null for a configured value that is not a usable origin, as the sitemap does', () => {
    for (const setting of ['https://user:pw@a.example', 'https://user@a.example', 'ftp://a.example', 'a.example', 'javascript:alert(1)']) {
      expect(configuredStorefrontOrigin({ setting, env: 'https://b.example' })).toBeNull();
    }
    expect(configuredStorefrontOrigin({ setting: undefined, env: 'ftp://b.example' })).toBeNull();
  });
});

describe('storefrontLinkBaseOf', () => {
  it('keeps a path and drops the trailing slash, the query and the fragment', () => {
    expect(storefrontLinkBaseOf(' https://shop.example/ ')).toBe('https://shop.example');
    expect(storefrontLinkBaseOf('https://shop.example:8443/pl/shop/?x=1#top')).toBe('https://shop.example:8443/pl/shop');
  });

  it('answers null for what no link can be built on', () => {
    for (const value of [null, undefined, '', '  ', 'shop.example', 'ftp://shop.example', 'javascript:alert(1)', 'https://user:pw@shop.example']) {
      expect(storefrontLinkBaseOf(value), String(value)).toBeNull();
    }
  });
});

describe('configuredStorefrontAddress', () => {
  it('takes the setting, else the environment value', () => {
    expect(configuredStorefrontAddress({ setting: 'https://a.example/x', env: 'https://b.example' })).toBe('https://a.example/x');
    expect(configuredStorefrontAddress({ setting: ' ', env: 'https://b.example/' })).toBe('https://b.example');
    expect(configuredStorefrontAddress({ setting: null, env: undefined })).toBeNull();
  });

  it('passes over a setting it cannot use, as configuredStorefrontOrigin does not', () => {
    const input = { setting: 'a.example', env: 'https://b.example' };
    expect(configuredStorefrontAddress(input)).toBe('https://b.example');
    expect(configuredStorefrontOrigin(input)).toBeNull();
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
