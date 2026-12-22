import { describe, expect, it } from 'vitest';
// @ts-expect-error -- Vite's `?raw` suffix: this package type-checks with no Node or DOM types,
// so the source is read through the test runner rather than `node:fs`.
import rawSignatureSource from './filter-landing-page-signature.ts?raw';
import {
  canonicalLandingFilters,
  composeLandingRedirect,
  LandingFilterSyntaxError,
  landingFilterSignature,
  parseLandingFilters,
  requestLandingSignature,
  type LandingRedirectPart,
} from './filter-landing-pages.js';
import * as signatureSubpath from './filter-landing-page-signature.js';
import {
  LANDING_PARSE_EQUIVALENCE_VECTORS,
  LANDING_PARSE_ERROR_VECTORS,
  LANDING_REDIRECT_COMPOSITION_VECTORS,
  LANDING_REQUEST_VECTORS,
  LANDING_SIGNATURE_VECTORS,
  type LandingRedirectPartVector,
} from './filter-landing-pages.vectors.js';

/**
 * `specs/218-filter-landing-pages/` T003 — the filter landing page signature
 * (`contracts/storefront-api.md` §1, §3; research R-2, R-3; ruling OQ-4).
 *
 * The vectors are shared with the backend and the storefront tests; this file proves the pure
 * helpers against them, decoding a request's query once the way `URLSearchParams` does.
 */

/**
 * Decodes a query component exactly once, as `URLSearchParams` does: `+` is a space, then one
 * percent-decoding. (`URLSearchParams` itself is not in this package's type-check program, which
 * carries no DOM or Node types.)
 */
function decodeOnce(component: string): string {
  return decodeURIComponent(component.replace(/\+/g, ' '));
}

/** A category request's `filter[attr.<key>]` values, decoded once, as the storefront collects them. */
function collectRequest(query: string): { attributeFilters: Record<string, string[]>; hasPriceBound: boolean } {
  const attributeFilters: Record<string, string[]> = {};
  let hasPriceBound = false;
  for (const pair of query.split('&')) {
    if (pair === '') continue;
    const at = pair.indexOf('=');
    const name = decodeOnce(at === -1 ? pair : pair.slice(0, at));
    const value = at === -1 ? '' : decodeOnce(pair.slice(at + 1));
    if (name === 'minPrice' || name === 'maxPrice') hasPriceBound = true;
    const match = /^filter\[attr\.(.+)\]$/.exec(name);
    if (match) (attributeFilters[match[1]!] ??= []).push(value);
  }
  return { attributeFilters, hasPriceBound };
}

describe('canonicalLandingFilters and landingFilterSignature', () => {
  it.each(LANDING_SIGNATURE_VECTORS.map((vector) => [vector.name, vector] as const))('%s', (_name, vector) => {
    expect(canonicalLandingFilters(vector.filters)).toEqual(vector.canonical);
    expect(landingFilterSignature(vector.filters)).toBe(vector.signature);
  });

  it('is insensitive to the order of keys and values', () => {
    const a = [
      { attributeKey: 'brand', values: ['makita', 'bosch'] },
      { attributeKey: 'voltage', values: ['18v'] },
    ];
    const b = [
      { attributeKey: 'voltage', values: ['18v'] },
      { attributeKey: 'brand', values: ['bosch', 'makita'] },
    ];
    expect(landingFilterSignature(a)).toBe(landingFilterSignature(b));
  });

  it('does not change its input', () => {
    const input = [{ attributeKey: 'brand', values: ['makita', 'bosch'] }];
    canonicalLandingFilters(input);
    expect(input).toEqual([{ attributeKey: 'brand', values: ['makita', 'bosch'] }]);
  });
});

describe('parseLandingFilters', () => {
  it.each(LANDING_SIGNATURE_VECTORS.map((vector) => [vector.name, vector] as const))('reads back %s', (_name, vector) => {
    expect(parseLandingFilters(vector.signature)).toEqual(vector.canonical);
    expect(landingFilterSignature(parseLandingFilters(vector.signature))).toBe(vector.signature);
  });

  it.each(LANDING_PARSE_EQUIVALENCE_VECTORS.map((vector) => [vector.text, vector.signature] as const))(
    'reads %s as the canonical %s',
    (text, signature) => {
      expect(landingFilterSignature(parseLandingFilters(text))).toBe(signature);
    },
  );

  it.each(LANDING_PARSE_ERROR_VECTORS.map((text) => [JSON.stringify(text), text] as const))('refuses %s', (_label, text) => {
    expect(() => parseLandingFilters(text)).toThrow(LandingFilterSyntaxError);
  });
});

describe('requestLandingSignature', () => {
  it.each(LANDING_REQUEST_VECTORS.map((vector) => [vector.name, vector] as const))('%s', (_name, vector) => {
    expect(requestLandingSignature(collectRequest(vector.query))).toBe(vector.signature);
  });

  it('does not match a page stored in lower case from an upper-case request (research R-3)', () => {
    const stored = landingFilterSignature([{ attributeKey: 'brand', values: ['bosch'] }]);
    expect(requestLandingSignature(collectRequest('filter[attr.brand]=BOSCH'))).not.toBe(stored);
    expect(requestLandingSignature(collectRequest('filter[attr.brand]=%62osch'))).toBe(stored);
    expect(requestLandingSignature(collectRequest('filter[attr.brand]=%2562osch'))).not.toBe(stored);
  });

  it('answers null for an empty input', () => {
    expect(requestLandingSignature({ attributeFilters: {}, hasPriceBound: false })).toBeNull();
  });
});

describe('composeLandingRedirect (214 × resolve, research R-2 step 4)', () => {
  const part = (vector: LandingRedirectPartVector): LandingRedirectPart =>
    vector === 'none' ? { redirect: false } : { redirect: true, permanent: vector === 'permanent' };

  it.each(LANDING_REDIRECT_COMPOSITION_VECTORS.map((v) => [v.category, v.resolve, v.answer] as const))(
    '214 %s + resolve %s ⇒ %s',
    (category, resolve, answer) => {
      expect(composeLandingRedirect(part(category), part(resolve))).toBe(answer);
    },
  );
});

describe('the signature helpers are on a Zod-free subpath', () => {
  const code = (rawSignatureSource as string).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('exports the same functions as the package entry', () => {
    expect(signatureSubpath.landingFilterSignature).toBe(landingFilterSignature);
    expect(signatureSubpath.requestLandingSignature).toBe(requestLandingSignature);
    expect(signatureSubpath.parseLandingFilters).toBe(parseLandingFilters);
    expect(signatureSubpath.canonicalLandingFilters).toBe(canonicalLandingFilters);
    expect(signatureSubpath.composeLandingRedirect).toBe(composeLandingRedirect);
  });

  it('imports nothing', () => {
    expect(code).toContain('export function landingFilterSignature');
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/\bimport\(/);
    expect(code).not.toMatch(/['"]zod['"]/);
  });
});
