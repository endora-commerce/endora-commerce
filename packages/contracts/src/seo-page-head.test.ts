import { describe, expect, it } from 'vitest';
// @ts-expect-error -- Vite's `?raw` suffix: this package type-checks with no Node or DOM types,
// so the source is read through the test runner rather than `node:fs`.
import rawSource from './seo-page-head.ts?raw';
import { resolvePageHead } from './seo-page-head.js';
import {
  PAGE_HEAD_ALTERNATES_VECTORS,
  PAGE_HEAD_IDENTITY_VECTORS,
  PAGE_HEAD_LISTING_STATE_VECTORS,
  PAGE_HEAD_SURFACE_VECTORS,
  PAGE_HEAD_TABLE_VECTORS,
  PAGE_HEAD_VECTORS,
} from './seo-page-head.vectors.js';

/** `specs/220-page-robots-canonical/` T001 — the shared vectors and the resolver's properties. */
describe('resolvePageHead — shared vectors', () => {
  it.each(PAGE_HEAD_TABLE_VECTORS.map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    expect(resolvePageHead(vector.input)).toEqual(vector.expected);
  });

  it.each(PAGE_HEAD_LISTING_STATE_VECTORS.map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    expect(resolvePageHead(vector.input)).toEqual(vector.expected);
  });

  it.each(PAGE_HEAD_SURFACE_VECTORS.map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    expect(resolvePageHead(vector.input)).toEqual(vector.expected);
  });

  it.each(PAGE_HEAD_ALTERNATES_VECTORS.map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    expect(resolvePageHead(vector.input)).toEqual(vector.expected);
  });

  it.each(PAGE_HEAD_IDENTITY_VECTORS.map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    expect(resolvePageHead(vector.input)).toEqual(vector.expected);
  });
});

describe('the vectors', () => {
  it('hold the 24 rows of §3a', () => {
    expect(PAGE_HEAD_TABLE_VECTORS).toHaveLength(24);
  });

  it('have unique names, so a consumer can address one', () => {
    const names = PAGE_HEAD_VECTORS.map((v) => v.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('never expect a noindex beside a canonical or alternates (SC-001)', () => {
    for (const vector of PAGE_HEAD_VECTORS) {
      if (vector.expected.robots?.index === false) {
        expect(vector.expected.canonical, vector.name).toBeNull();
        expect(vector.expected.languages, vector.name).toBeNull();
      }
    }
  });
});

describe('resolvePageHead — properties', () => {
  it('never answers noindex beside a canonical (SC-001)', () => {
    for (const vector of PAGE_HEAD_VECTORS) {
      const head = resolvePageHead(vector.input);
      if (head.robots?.index === false) expect(head.canonical, vector.name).toBeNull();
    }
  });

  it('does not change its input', () => {
    for (const vector of PAGE_HEAD_VECTORS) {
      const before = JSON.stringify(vector.input);
      resolvePageHead(vector.input);
      expect(JSON.stringify(vector.input), vector.name).toBe(before);
    }
  });
});

describe('seo-page-head.ts is pure', () => {
  const code = (rawSource as string).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('reads the file it checks', () => {
    expect(code).toContain('export function resolvePageHead');
  });

  it('imports nothing, so a storefront bundle gains no Zod', () => {
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/\bimport\(/);
  });
});
