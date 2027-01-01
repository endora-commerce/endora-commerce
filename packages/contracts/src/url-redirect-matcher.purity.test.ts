import { describe, expect, it } from 'vitest';
// @ts-expect-error -- Vite's `?raw` suffix: this package type-checks with no Node or DOM types,
// so the source is read through the test runner rather than `node:fs`.
import rawSource from './url-redirect-matcher.ts?raw';

/**
 * `specs/213-url-redirects/` T011 — the storefront middleware imports
 * `@endora-commerce/contracts/url-redirect-matcher`, so the file must stay pure: no runtime
 * global a middleware runtime may lack, no I/O, and no import that would drag Zod or the platform
 * into the middleware bundle.
 */
const source = rawSource as string;
/** The source with comments removed, so prose about `process` does not count. */
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('url-redirect-matcher.ts is pure', () => {
  it('reads the file it checks', () => {
    expect(code).toContain('export function matchRedirect');
  });

  it('imports nothing', () => {
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/\bimport\(/);
    expect(code).not.toMatch(/\brequire\(/);
  });

  it.each([
    ['process', /\bprocess\b/],
    ['fetch', /\bfetch\b/],
    ['a node: module', /['"]node:/],
    ['zod', /['"]zod['"]/],
    ['@endora-commerce/platform', /@endora-commerce\/platform/],
    ['globalThis', /\bglobalThis\b/],
  ])('references no %s', (_name, pattern) => {
    expect(code).not.toMatch(pattern);
  });
});
