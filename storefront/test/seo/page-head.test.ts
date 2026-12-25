import { describe, expect, it } from 'vitest';
import type { PageHead } from '@endora-commerce/contracts';
import { PAGE_HEAD_VECTORS } from '@endora-commerce/contracts/seo-page-head.vectors';
import { pageHeadMetadata } from '../../lib/seo/page-head';
import { pairedAlternates } from '../../lib/seo/paired-alternates';

/**
 * `specs/220-page-robots-canonical/` T050 — `contracts/storefront-head.md`, `page-head-resolution.md`
 * §3, §6. The storefront's half of the shared vectors: every vector the contracts package holds
 * `resolvePageHead` to, run through the members a route's `Metadata` takes from it.
 *
 * What a route emits for a resolved head:
 * - no `robots` key at all when the head restricts nothing — the page leaves the layout as it does
 *   today (FR-010, SC-001); the channel's default robots is the layout's own element and the
 *   middleware's header, untouched (FR-014);
 * - `noindex` as `{ index: false, follow }` (`noindex, follow` / `noindex, nofollow`, the table's
 *   "Meta" column), and P's `nofollow` alone as `{ follow: false }` (`nofollow`): no `index` token is
 *   written, so the page never states anything less restrictive than the channel;
 * - `alternates.canonical` always present (the route's literal, `check:storefront-indexability`),
 *   `null` when the head carries none, and `languages` only where the head has alternates.
 */

/**
 * The resolved head as a route writes it. Issue #3208 adds one rule on top of the shared resolver:
 * alternates that pair no two languages are not written, as the sitemap writes none for a page
 * listed in one language (`lib/seo/paired-alternates.ts`).
 */
function expectedMembers(head: PageHead): Record<string, unknown> {
  const languages = pairedAlternates(head.languages);
  const members: Record<string, unknown> = {
    alternates: { canonical: head.canonical, ...(languages !== undefined ? { languages } : {}) },
  };
  if (head.robots !== null) {
    members['robots'] = head.robots.index ? { follow: false } : { index: false, follow: head.robots.follow };
  }
  return members;
}

describe('pageHeadMetadata — the shared vectors (220 T050)', () => {
  it.each(PAGE_HEAD_VECTORS.map((vector) => [vector.name, vector] as const))('%s', (_name, vector) => {
    const { own, ...rest } = vector.input;
    expect(pageHeadMetadata(own, rest)).toEqual(expectedMembers(vector.expected));
  });

  it('runs every vector the contracts package holds', () => {
    expect(PAGE_HEAD_VECTORS.length).toBeGreaterThanOrEqual(40);
  });
});

describe('pageHeadMetadata — robots is emitted only when it restricts (FR-010)', () => {
  const own = { canonical: '/p/drill', languages: { 'en-US': '/p/drill', 'pl-PL': '/pl/p/wiertarka', 'x-default': '/p/drill' } };
  const directives = (robots: { index: boolean; follow: boolean } | null) => ({
    robots,
    canonicalPath: null,
    excludedLanguages: [],
    defaultLanguage: 'en-US',
  });

  it('has no robots key for directives null', () => {
    expect(Object.hasOwn(pageHeadMetadata(own, { directives: null }), 'robots')).toBe(false);
  });

  it('has no robots key for a stored Index, follow (C-2)', () => {
    expect(Object.hasOwn(pageHeadMetadata(own, { directives: directives({ index: true, follow: true }) }), 'robots')).toBe(false);
  });

  it('writes nofollow alone, never an index token', () => {
    expect(pageHeadMetadata(own, { directives: directives({ index: true, follow: false }) }).robots).toEqual({ follow: false });
  });

  it('writes noindex with no canonical and no alternates', () => {
    expect(pageHeadMetadata(own, { directives: directives({ index: false, follow: true }) })).toEqual({
      robots: { index: false, follow: true },
      alternates: { canonical: null },
    });
  });

  it('keeps the very alternates object it was given when nothing is excluded (byte-identical, SC-002)', () => {
    expect(pageHeadMetadata(own, { directives: null }).alternates.languages).toBe(own.languages);
  });

  it('has no languages key for a page with no alternates of its own', () => {
    expect(pageHeadMetadata({ canonical: '/about' }, { directives: null })).toEqual({ alternates: { canonical: '/about' } });
  });
});

describe('pageHeadMetadata — a page left with one language names none (issue #3208)', () => {
  const directives = (excludedLanguages: string[]) => ({
    robots: null,
    canonicalPath: null,
    excludedLanguages,
    defaultLanguage: 'pl-PL',
  });

  it('writes no alternates for a page that has one language and x-default of its own', () => {
    const own = { canonical: '/pl/o-nas', languages: { 'pl-PL': '/pl/o-nas', 'x-default': '/o-nas' } };
    expect(pageHeadMetadata(own, { directives: null })).toEqual({ alternates: { canonical: '/pl/o-nas' } });
  });

  it('writes no alternates when excluding a language version leaves one language and x-default', () => {
    const own = {
      canonical: '/pl/p/wiertarka',
      languages: { 'pl-PL': '/pl/p/wiertarka', 'en-US': '/en/p/drill', 'x-default': '/p/wiertarka' },
    };
    expect(pageHeadMetadata(own, { directives: directives(['en-US']) })).toEqual({ alternates: { canonical: '/pl/p/wiertarka' } });
  });

  it('keeps the alternates of a page in two languages', () => {
    const own = { canonical: '/pl/o-nas', languages: { 'pl-PL': '/pl/o-nas', 'en-US': '/en/about-us' } };
    expect(pageHeadMetadata(own, { directives: null }).alternates.languages).toBe(own.languages);
  });
});

describe('pairedAlternates', () => {
  it('counts languages, not x-default', () => {
    expect(pairedAlternates({ 'pl-PL': '/pl/a', 'x-default': '/a' })).toBeUndefined();
    expect(pairedAlternates({ 'x-default': '/a' })).toBeUndefined();
    expect(pairedAlternates({})).toBeUndefined();
    expect(pairedAlternates(null)).toBeUndefined();
    expect(pairedAlternates(undefined)).toBeUndefined();
    const two = { 'pl-PL': '/pl/a', 'en-US': '/en/a', 'x-default': '/a' };
    expect(pairedAlternates(two)).toBe(two);
  });
});
