import { describe, expect, it } from 'vitest';
// @ts-expect-error -- Vite's `?raw` suffix: this package type-checks with no Node or DOM types,
// so the source is read through the test runner rather than `node:fs`.
import rawSource from './seo-page-head.ts?raw';
import { resolvePageHead, type PageHead, type PageHeadDirectives, type PageHeadInput, type PageHeadRobots } from './seo-page-head.js';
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

/**
 * Every combination of the resolver's inputs, not only the vectors: R, E and F each absent, `false`
 * or `true`; `directives` `null` or every P (none and the four pairs) × C (none or an active target) ×
 * every subset of excluded languages × both default languages; S with and without alternates. The
 * invariants are the table's, stated once over the whole space (SC-001, FR-011 – FR-013).
 */
const FLAGS = [undefined, false, true] as const;
const ROBOTS: readonly (PageHeadRobots | null)[] = [
  null,
  { index: true, follow: true },
  { index: false, follow: true },
  { index: true, follow: false },
  { index: false, follow: false },
];
const SWEEP_LANGUAGES = ['en', 'pl', 'de'] as const;
const OWN_ALTERNATES = { en: '/c/drills', pl: '/pl/c/wiertarki', de: '/de/c/bohrer', 'x-default': '/c/drills' } as const;
const OWNS: readonly PageHeadInput['own'][] = [
  { canonical: '/pl/c/wiertarki' },
  { canonical: '/pl/c/wiertarki', languages: OWN_ALTERNATES },
  { canonical: '/pl/c/wiertarki', languages: { pl: '/pl/c/wiertarki', 'x-default': '/c/drills' } },
];

function subsets<T>(items: readonly T[]): T[][] {
  return items.reduce<T[][]>((all, item) => [...all, ...all.map((subset) => [...subset, item])], [[]]);
}

function* everyDirectives(): Generator<PageHeadDirectives | null> {
  yield null;
  for (const robots of ROBOTS)
    for (const canonicalPath of [null, '/pl/c/wiertarki-akumulatorowe'])
      for (const excludedLanguages of subsets(SWEEP_LANGUAGES))
        for (const defaultLanguage of ['en', 'pl']) yield { robots, canonicalPath, excludedLanguages, defaultLanguage };
}

function* everyInput(): Generator<PageHeadInput> {
  for (const own of OWNS)
    for (const routeNoindex of FLAGS)
      for (const emptyLanding of FLAGS)
        for (const listingNoindex of FLAGS)
          for (const directives of everyDirectives()) {
            yield {
              own,
              ...(routeNoindex === undefined ? {} : { routeNoindex }),
              ...(emptyLanding === undefined ? {} : { emptyLanding }),
              ...(listingNoindex === undefined ? {} : { listingNoindex }),
              directives,
            };
          }
}

/** The invariants every head must hold; the first one broken, or `null`. */
function pageHeadViolation(input: PageHeadInput, head: PageHead): string | null {
  const pageNoindex =
    input.routeNoindex === true || input.emptyLanding === true || input.listingNoindex === true || input.directives?.robots?.index === false;
  if (head.robots?.index === false && (head.canonical !== null || head.languages !== null)) {
    return 'a noindex head carries a canonical or alternates';
  }
  if (pageNoindex !== (head.robots?.index === false)) return 'noindex does not follow R, E, F and P';
  if ((input.directives?.robots?.follow === false) !== (head.robots?.follow === false)) return 'nofollow does not follow P';
  if (head.robots !== null && head.robots.index && head.robots.follow) return 'index, follow is emitted';
  if (pageNoindex) return null;
  if (head.canonical === null) return 'an indexable head has no canonical';
  const target = input.directives?.canonicalPath ?? null;
  if (target !== null) return head.canonical === target && head.languages === null ? null : 'an active override is not the canonical alone';
  if (head.canonical !== input.own.canonical) return 'the own canonical is not kept';
  const excluded = new Set(input.directives?.excludedLanguages ?? []);
  for (const key of Object.keys(head.languages ?? {})) {
    if (!(key in (input.own.languages ?? {}))) return `alternate ${key} is invented`;
    if (excluded.has(key)) return `excluded version ${key} is an alternate`;
    if (key === 'x-default' && input.directives !== null && excluded.has(input.directives.defaultLanguage)) {
      return 'x-default survives its excluded default language';
    }
  }
  if (head.languages !== null && Object.keys(head.languages).every((key) => key === 'x-default') && excluded.size > 0) {
    return 'only x-default is left';
  }
  if (input.directives === null || excluded.size === 0) {
    return head.languages === (input.own.languages ?? null) ? null : 'alternates changed with nothing excluded';
  }
  return null;
}

describe('resolvePageHead — every combination of its inputs', () => {
  it('holds the invariants of the table over the whole input space (SC-001)', () => {
    let count = 0;
    const failures: string[] = [];
    for (const input of everyInput()) {
      count += 1;
      const violation = pageHeadViolation(input, resolvePageHead(input));
      if (violation !== null && failures.length < 5) failures.push(`${violation}: ${JSON.stringify(input)}`);
    }
    // 3 S × 27 (R, E, F) × (1 + 5 P × 2 C × 8 subsets × 2 defaults) = 81 × 161.
    expect(count).toBe(13_041);
    expect(failures).toEqual([]);
  });

  it('the invariant check refuses a head with noindex beside a canonical', () => {
    const input: PageHeadInput = { own: { canonical: '/x' }, routeNoindex: true, directives: null };
    expect(pageHeadViolation(input, { robots: { index: false, follow: true }, canonical: '/x', languages: null })).toBe(
      'a noindex head carries a canonical or alternates',
    );
    expect(pageHeadViolation(input, { robots: { index: false, follow: true }, canonical: null, languages: { en: '/x' } })).toBe(
      'a noindex head carries a canonical or alternates',
    );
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
