import { describe, expect, it } from 'vitest';
import type { AddressClass, SeoEntityType, SitemapCandidate, SitemapSource } from '@endora-commerce/contracts';
import {
  PageDirectiveResolver,
  type DirectiveChannel,
  type DirectiveRow,
  type PageDirectiveResolverDeps,
} from './page-directive-resolver.service.js';

/**
 * `specs/220-page-robots-canonical/` T010, T010a — `contracts/page-head-resolution.md` §2 and §4 over
 * fake owner ports: the scope walk, the canonical override state C for identity targets (products,
 * categories, CMS pages) and for paths (the page address lookup of step 3.2, T029, and the rest of
 * step 3), one hop, the home rule, the excluded language versions, the batching and the presence gates.
 */

const RETAIL: DirectiveChannel = { id: '10000000-0000-4000-8000-000000000001', code: 'retail', languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false };
const B2B: DirectiveChannel = { id: '10000000-0000-4000-8000-000000000002', code: 'b2b', languages: ['pl-PL', 'en-US'], defaultLanguage: 'en-US', prefixDefaultLanguage: false };

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = id(1); // the page under test (a product unless stated)
const B = id(2); // a product target
const C = id(3); // a category
const D = id(4); // a CMS page
const E = id(5); // another category
const HOME = id(6); // the CMS page chosen as home

interface ProductFixture {
  keys: Record<string, Record<string, string>>; // channel → language → key
  live: Record<string, string[]>; // channel → live languages
  visibility?: 'public' | 'logged_in_only';
  windowUntil?: Date;
}

interface CmsFixture {
  slug: string;
  status?: 'published' | 'draft';
  active?: boolean;
  links: Record<string, Record<string, string>>; // channel → language → logical url
}

function world() {
  const rows: DirectiveRow[] = [];
  const products = new Map<string, ProductFixture>();
  const categories = new Map<string, { live: boolean; paths: Record<string, Record<string, string>> }>();
  const cms = new Map<string, CmsFixture>();
  const homeSlug: Record<string, string> = {};
  const redirected = new Set<string>();
  const present = new Set(['catalog', 'cms', 'url_redirects']);
  /** Who holds a path: `channel|language|logical path` → the holder, answered by its type's source. */
  const holders = new Map<string, { entityType: SeoEntityType; entityId: string; class: AddressClass }>();
  /** Types whose source does not implement `entitiesAtPaths`. */
  const withoutLookup = new Set<SeoEntityType>();
  const asked: Array<{ type: SeoEntityType; channel: string; items: string[] }> = [];
  const calls: Record<string, number> = {};
  const count = (name: string) => {
    calls[name] = (calls[name] ?? 0) + 1;
  };

  const deps: PageDirectiveResolverDeps = {
    rows: async (entityType: SeoEntityType, entityIds: readonly string[]) => {
      count(`rows:${entityType}`);
      return rows.filter((row) => row.entityType === entityType && entityIds.includes(row.entityId));
    },
    products: {
      findByIds: async (ids) => {
        count('products.findByIds');
        return ids.filter((pid) => products.has(pid)).map((pid) => ({ id: pid, slug: `slug-${pid}` }) as never);
      },
      effectiveKeys: async (ids, channelId) => {
        count('products.effectiveKeys');
        const out = new Map<string, Map<string, string>>();
        for (const pid of ids) {
          const keys = products.get(pid)?.keys[channelId];
          if (keys) out.set(pid, new Map(Object.entries(keys)));
        }
        return out;
      },
      describeChannelAvailability: async (ids, channelId) => {
        count('products.describeChannelAvailability');
        const out = new Map();
        for (const pid of ids) {
          const product = products.get(pid);
          if (!product?.keys[channelId]) continue;
          out.set(pid, {
            liveLanguages: product.live[channelId] ?? [],
            window: { from: null, until: product.windowUntil ?? null },
            audience: { visibility: product.visibility ?? 'public', allowedOrganizationIds: [] },
          });
        }
        return out;
      },
    },
    categories: {
      findByIds: async (ids) => {
        count('categories.findByIds');
        return ids.filter((cid) => categories.get(cid)?.live).map((cid) => ({ id: cid }) as never);
      },
      reachableStorefrontPaths: async (ids, channelId, options) => {
        count(`categories.reachableStorefrontPaths:${options?.memberOnly === true ? 'member' : 'any'}`);
        const out = new Map<string, Map<string, string>>();
        for (const cid of ids) {
          const paths = categories.get(cid)?.paths[channelId];
          if (paths) out.set(cid, new Map(Object.entries(paths)));
        }
        return out;
      },
    },
    cmsPages: () => {
      count('cmsPages.resolve');
      return {
        findByIds: async (ids) => {
          count('cms.findByIds');
          return ids
            .filter((pid) => cms.has(pid))
            .map((pid) => {
              const page = cms.get(pid)!;
              return { id: pid, slug: page.slug, status: page.status ?? 'published', active: page.active ?? true } as never;
            });
        },
        findStorefrontLinks: async (ids, scope) => {
          count('cms.findStorefrontLinks');
          return ids.flatMap((pid) => {
            const url = cms.get(pid)?.links[scope.salesChannelId]?.[scope.language];
            return url === undefined ? [] : [{ id: pid, name: 'page', url }];
          });
        },
      };
    },
    homePageSlug: async (channelId) => {
      count('homePageSlug');
      return homeSlug[channelId] ?? '';
    },
    redirects: () => {
      count('redirects.resolve');
      return {
        redirectSources: async (channelId: string, items: readonly SitemapCandidate[]) => {
          count('redirects.redirectSources');
          return items.map((item) => redirected.has(`${channelId}|${item.languageCode}|${item.rawPath}`));
        },
      };
    },
    isPresent: (moduleId) => present.has(moduleId),
    pathSources: () => {
      count('pathSources');
      const types: SeoEntityType[] = ['product', 'category', 'cms_page'];
      const sources: Array<Pick<SitemapSource, 'seoEntityType' | 'entitiesAtPaths'>> = types.map((type) =>
        withoutLookup.has(type)
          ? { seoEntityType: type }
          : {
              seoEntityType: type,
              entitiesAtPaths: async (channel, items) => {
                count(`entitiesAtPaths:${type}`);
                asked.push({ type, channel: channel.id, items: items.map((item) => `${item.languageCode}|${item.logicalPath}`) });
                const out = new Map<string, { entityId: string; class: AddressClass }>();
                for (const item of items) {
                  const held = holders.get(`${channel.id}|${item.languageCode}|${item.logicalPath}`);
                  if (held?.entityType === type) out.set(`${item.languageCode}\n${item.logicalPath}`, { entityId: held.entityId, class: held.class });
                }
                return out;
              },
            },
      );
      // A source with no SEO entity type answers for no page, whatever it implements.
      return [...sources, { entitiesAtPaths: async () => { throw new Error('a source without seoEntityType is never asked'); } }];
    },
  };
  const row = (over: Partial<DirectiveRow> & Pick<DirectiveRow, 'entityType' | 'entityId'>): void => {
    rows.push({
      salesChannelId: null,
      locale: null,
      robots: null,
      canonicalKind: null,
      canonicalEntityType: null,
      canonicalEntityId: null,
      canonicalPath: null,
      ...over,
    });
  };
  return { deps, rows, row, products, categories, cms, homeSlug, redirected, present, holders, withoutLookup, asked, calls, resolver: new PageDirectiveResolver(deps) };
}

type World = ReturnType<typeof world>;

/** A product on both channels, live in both languages, with a key per language. */
function product(w: World, pid: string, name: string): void {
  w.products.set(pid, {
    keys: { [RETAIL.id]: { 'pl-PL': `${name}-pl`, 'en-US': `${name}-en` }, [B2B.id]: { 'pl-PL': `${name}-pl`, 'en-US': `${name}-en` } },
    live: { [RETAIL.id]: ['pl-PL', 'en-US'], [B2B.id]: ['pl-PL', 'en-US'] },
  });
}

const canonicalTo = (entityType: SeoEntityType, entityId: string) => ({
  canonicalKind: 'entity' as const,
  canonicalEntityType: entityType,
  canonicalEntityId: entityId,
});

async function stateOf(w: World, page: { entityType: SeoEntityType; entityId: string }, channel: DirectiveChannel, language: string) {
  const answer = await w.resolver.evaluate(page, channel);
  return answer.languages.get(language)!;
}

describe('the scope walk (T010)', () => {
  it('reads a product field by field: channel × language, then channel, then Global', async () => {
    const w = world();
    product(w, A, 'a');
    w.row({ entityType: 'product', entityId: A, robots: 'NOINDEX, NOFOLLOW' });
    w.row({ entityType: 'product', entityId: A, salesChannelId: RETAIL.id, robots: 'INDEX, NOFOLLOW', canonicalKind: 'self' });
    w.row({ entityType: 'product', entityId: A, salesChannelId: RETAIL.id, locale: 'en-US', robots: 'INDEX, FOLLOW' });
    const en = await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US');
    const pl = await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'pl-PL');
    const b2b = await stateOf(w, { entityType: 'product', entityId: A }, B2B, 'pl-PL');
    expect(en.robots).toEqual({ index: true, follow: true });
    expect(pl.robots).toEqual({ index: true, follow: false });
    expect(b2b.robots).toEqual({ index: false, follow: false });
    // `self` at the channel row is "this page": no override, in both of its languages.
    expect(en.canonical).toEqual({ state: 'none' });
    expect(b2b.excluded).toBe(true);
    expect(en.excluded).toBe(false);
  });

  it('reads a CMS page from its language row only', async () => {
    const w = world();
    w.cms.set(D, { slug: 'o-nas', links: { [RETAIL.id]: { 'pl-PL': '/o-nas', 'en-US': '/about' } } });
    w.row({ entityType: 'cms_page', entityId: D, locale: 'pl-PL', robots: 'NOINDEX, FOLLOW' });
    const answer = await w.resolver.evaluate({ entityType: 'cms_page', entityId: D }, RETAIL);
    expect(answer.languages.get('pl-PL')?.robots).toEqual({ index: false, follow: true });
    expect(answer.languages.get('en-US')?.robots).toBeNull();
    expect(answer.excludedLanguages).toEqual(['pl-PL']);
  });
});

describe('identity targets — products and CMS pages (T010)', () => {
  it('an active override to a product is its address in the page language, verified', async () => {
    const w = world();
    product(w, A, 'a');
    product(w, B, 'b');
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('product', B) });
    expect(await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).toMatchObject({
      canonical: { state: 'active', path: '/en/p/b-en', verified: true, target: { entityType: 'product', entityId: B } },
      excluded: true,
    });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'pl-PL')).canonical).toMatchObject({ state: 'active', path: '/p/b-pl' });
  });

  it.each([
    ['target_missing', (w: World): unknown => w.products.delete(B)],
    ['target_unavailable', (w: World): unknown => (w.products.get(B)!.live[RETAIL.id] = ['pl-PL'])],
    ['target_unavailable', (w: World): unknown => (w.products.get(B)!.visibility = 'logged_in_only')],
    ['target_unavailable', (w: World): unknown => (w.products.get(B)!.windowUntil = new Date(Date.now() - 60_000))],
    ['target_noindex', (w: World): unknown => w.row({ entityType: 'product', entityId: B, robots: 'NOINDEX, FOLLOW' })],
    // B's own override names a product that does not exist: it is inactive, and B still counts as
    // canonicalised — whether B's override is active is never asked (one hop).
    ['target_canonicalised', (w: World): unknown => w.row({ entityType: 'product', entityId: B, ...canonicalTo('product', id(99)) })],
    ['target_canonicalised', (w: World): unknown => w.row({ entityType: 'product', entityId: B, canonicalKind: 'path', canonicalPath: '/x' })],
    ['target_redirected', (w: World): unknown => w.redirected.add(`${RETAIL.id}|en-US|/en/p/b-en`)],
  ] as const)('%s', async (reason, arrange) => {
    const w = world();
    product(w, A, 'a');
    product(w, B, 'b');
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('product', B) });
    arrange(w);
    const state = await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US');
    expect(state.canonical).toEqual({ state: 'inactive', reason, target: { entityType: 'product', entityId: B } });
    expect(state.excluded).toBe(false);
  });

  it('target_self when the override names the page itself', async () => {
    const w = world();
    product(w, A, 'a');
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('product', A) });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({ state: 'inactive', reason: 'target_self' });
  });

  it('a target whose own override is "this page" is not canonicalised', async () => {
    const w = world();
    product(w, A, 'a');
    product(w, B, 'b');
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('product', B) });
    w.row({ entityType: 'product', entityId: B, canonicalKind: 'self' });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({ state: 'active' });
  });

  it('A ↔ B: both are inactive, so both are self-canonical', async () => {
    const w = world();
    product(w, A, 'a');
    product(w, B, 'b');
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('product', B) });
    w.row({ entityType: 'product', entityId: B, ...canonicalTo('product', A) });
    for (const page of [A, B]) {
      expect((await stateOf(w, { entityType: 'product', entityId: page }, RETAIL, 'en-US')).canonical).toMatchObject({
        state: 'inactive',
        reason: 'target_canonicalised',
      });
    }
  });

  it('with URL redirects absent, no redirect is asked and none is reported', async () => {
    const w = world();
    product(w, A, 'a');
    product(w, B, 'b');
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('product', B) });
    w.redirected.add(`${RETAIL.id}|en-US|/en/p/b-en`);
    w.present.delete('url_redirects');
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({ state: 'active' });
    expect(w.calls['redirects.resolve']).toBeUndefined();
  });

  it('a CMS page target is its link in the language; one that is not published is unavailable', async () => {
    const w = world();
    product(w, A, 'a');
    w.cms.set(D, { slug: 'o-nas', links: { [RETAIL.id]: { 'pl-PL': '/o-nas', 'en-US': '/about' } } });
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('cms_page', D) });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({
      state: 'active',
      path: '/en/about',
    });
    w.cms.get(D)!.status = 'draft';
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({
      state: 'inactive',
      reason: 'target_unavailable',
    });
  });

  it('the CMS page chosen as home resolves to the home address, its own directives not consulted', async () => {
    const w = world();
    product(w, A, 'a');
    w.cms.set(HOME, { slug: 'start', links: { [RETAIL.id]: {} } });
    w.homeSlug[RETAIL.id] = '/Start/';
    w.row({ entityType: 'cms_page', entityId: HOME, locale: 'en-US', robots: 'NOINDEX, FOLLOW', ...canonicalTo('product', B) });
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('cms_page', HOME) });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({ state: 'active', path: '/en' });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'pl-PL')).canonical).toMatchObject({ state: 'active', path: '/' });
  });

  it('the home CMS page itself: isHome, and its directives have no effect', async () => {
    const w = world();
    w.cms.set(HOME, { slug: 'start', links: { [RETAIL.id]: { 'pl-PL': '/start' } } });
    w.homeSlug[RETAIL.id] = 'start';
    w.row({ entityType: 'cms_page', entityId: HOME, locale: 'pl-PL', robots: 'NOINDEX, FOLLOW' });
    const answer = await w.resolver.evaluate({ entityType: 'cms_page', entityId: HOME }, RETAIL);
    expect(answer.isHome).toBe(true);
    expect(answer.excludedLanguages).toEqual([]);
    expect(answer.languages.get('pl-PL')?.excluded).toBe(false);
    const storefront = await w.resolver.storefront({ entityType: 'cms_page', entityId: HOME }, RETAIL, 'pl-PL');
    expect(storefront).toEqual({ robots: null, canonicalPath: null, excludedLanguages: [], defaultLanguage: 'pl-PL' });
  });

  it('with CMS off a CMS target is missing and the CMS port is never resolved', async () => {
    const w = world();
    product(w, A, 'a');
    w.cms.set(D, { slug: 'o-nas', links: { [RETAIL.id]: { 'en-US': '/about' } } });
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('cms_page', D) });
    w.present.delete('cms');
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({
      state: 'inactive',
      reason: 'target_missing',
    });
    expect(w.calls['cmsPages.resolve']).toBeUndefined();
  });
});

describe('category identity targets (T010a)', () => {
  function withCategories() {
    const w = world();
    product(w, A, 'a');
    w.categories.set(C, { live: true, paths: { [RETAIL.id]: { 'pl-PL': '/c/wiertarki', 'en-US': '/c/drills' } } });
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('category', C) });
    return w;
  }

  it('is active at its 214 effective path in the language, reachable through memberOnly', async () => {
    const w = withCategories();
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({
      state: 'active',
      path: '/en/c/drills',
      verified: true,
      target: { entityType: 'category', entityId: C },
    });
    expect(w.calls['categories.reachableStorefrontPaths:member']).toBe(1);
  });

  it.each([
    ['target_missing', (w: World): unknown => (w.categories.get(C)!.live = false)],
    ['target_unavailable', (w: World): unknown => (w.categories.get(C)!.paths = {})],
    ['target_noindex', (w: World): unknown => w.row({ entityType: 'category', entityId: C, locale: 'en-US', robots: 'NOINDEX, NOFOLLOW' })],
    ['target_canonicalised', (w: World): unknown => w.row({ entityType: 'category', entityId: C, locale: 'en-US', ...canonicalTo('category', E) })],
    ['target_redirected', (w: World): unknown => w.redirected.add(`${RETAIL.id}|en-US|/en/c/drills`)],
  ] as const)('%s', async (reason, arrange) => {
    const w = withCategories();
    arrange(w);
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toEqual({
      state: 'inactive',
      reason,
      target: { entityType: 'category', entityId: C },
    });
  });

  it('a target directive in another language does not reach this one', async () => {
    const w = withCategories();
    w.row({ entityType: 'category', entityId: C, locale: 'pl-PL', robots: 'NOINDEX, FOLLOW' });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({ state: 'active' });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'pl-PL')).canonical).toMatchObject({ reason: 'target_noindex' });
  });

  it('target_self for a category naming itself', async () => {
    const w = withCategories();
    w.row({ entityType: 'category', entityId: C, locale: 'en-US', ...canonicalTo('category', C) });
    expect((await stateOf(w, { entityType: 'category', entityId: C }, RETAIL, 'en-US')).canonical).toMatchObject({ reason: 'target_self' });
  });
});

describe('path targets that no page holds (T010; step 3.3)', () => {
  function withPath(path: string) {
    const w = world();
    product(w, A, 'a');
    w.row({ entityType: 'product', entityId: A, canonicalKind: 'path', canonicalPath: path });
    return w;
  }

  it('a prefixed path is active and unverified in its language, target_language in the others', async () => {
    const w = withPath('/en/c/cordless-drills');
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toEqual({
      state: 'active',
      path: '/en/c/cordless-drills',
      verified: false,
      target: null,
    });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'pl-PL')).canonical).toEqual({
      state: 'inactive',
      reason: 'target_language',
      target: null,
    });
  });

  it('an unprefixed path is the default language of the channel it is evaluated on', async () => {
    const w = withPath('/c/drills');
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'pl-PL')).canonical).toMatchObject({ state: 'active' });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({ reason: 'target_language' });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, B2B, 'en-US')).canonical).toMatchObject({ state: 'active' });
    expect((await stateOf(w, { entityType: 'product', entityId: A }, B2B, 'pl-PL')).canonical).toMatchObject({ reason: 'target_language' });
  });

  it('target_self when the path is the page own address there', async () => {
    const w = withPath('/en/p/a-en');
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({ reason: 'target_self' });
  });

  it('target_redirected when a public rule has the path as its source; asked with the raw path and its language', async () => {
    const w = withPath('/en/c/old');
    w.redirected.add(`${RETAIL.id}|en-US|/en/c/old`);
    expect((await stateOf(w, { entityType: 'product', entityId: A }, RETAIL, 'en-US')).canonical).toMatchObject({ reason: 'target_redirected' });
  });
});

describe('excluded versions and batching (T010)', () => {
  it('excludes a language for P noindex or C active only', async () => {
    const w = world();
    product(w, A, 'a');
    product(w, B, 'b');
    w.row({ entityType: 'product', entityId: A, salesChannelId: RETAIL.id, locale: 'pl-PL', robots: 'INDEX, NOFOLLOW', ...canonicalTo('product', B) });
    w.row({ entityType: 'product', entityId: A, salesChannelId: RETAIL.id, locale: 'en-US', robots: 'INDEX, NOFOLLOW' });
    const answer = await w.resolver.evaluate({ entityType: 'product', entityId: A }, RETAIL);
    expect(answer.excludedLanguages).toEqual(['pl-PL']);
    const storefront = await w.resolver.storefront({ entityType: 'product', entityId: A }, RETAIL, 'en-US');
    expect(storefront).toEqual({ robots: { index: true, follow: false }, canonicalPath: null, excludedLanguages: ['pl-PL'], defaultLanguage: 'pl-PL' });
  });

  it('reads each owner once per target type per evaluation, however many languages and targets', async () => {
    const w = world();
    product(w, A, 'a');
    product(w, B, 'b');
    product(w, id(7), 'c');
    w.categories.set(C, { live: true, paths: { [RETAIL.id]: { 'pl-PL': '/c/wiertarki', 'en-US': '/c/drills' } } });
    w.row({ entityType: 'product', entityId: A, salesChannelId: RETAIL.id, locale: 'pl-PL', ...canonicalTo('product', B) });
    w.row({ entityType: 'product', entityId: A, salesChannelId: RETAIL.id, locale: 'en-US', ...canonicalTo('product', id(7)) });
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('category', C) });
    await w.resolver.evaluate({ entityType: 'product', entityId: A }, RETAIL);
    expect(w.calls).toMatchObject({
      'products.findByIds': 1,
      'products.effectiveKeys': 1,
      'products.describeChannelAvailability': 1,
      'redirects.redirectSources': 1,
    });
    // The page's own rows, then the product targets' rows (none for the category: no language takes it).
    expect(w.calls['rows:product']).toBe(2);
    expect(w.calls['categories.findByIds']).toBeUndefined();
  });

  it('a page with no directive stored reads nothing but its rows', async () => {
    const w = world();
    product(w, A, 'a');
    const answer = await w.resolver.evaluate({ entityType: 'product', entityId: A }, RETAIL);
    expect(answer.excludedLanguages).toEqual([]);
    expect(Object.keys(w.calls)).toEqual(['rows:product']);
  });
});

describe('status (T010)', () => {
  it('reports one element per language asked, with the page home flag', async () => {
    const w = world();
    w.cms.set(D, { slug: 'o-nas', links: { [RETAIL.id]: { 'pl-PL': '/o-nas' } } });
    w.row({ entityType: 'cms_page', entityId: D, locale: 'pl-PL', canonicalKind: 'path', canonicalPath: '/o-firmie' });
    const status = await w.resolver.status({ entityType: 'cms_page', entityId: D }, RETAIL, ['pl-PL']);
    expect(status).toEqual([
      {
        channelId: RETAIL.id,
        channelCode: 'retail',
        languageCode: 'pl-PL',
        canonical: { state: 'active', path: '/o-firmie', verified: false, target: null },
        excluded: true,
        pageNoindex: false,
        isHome: false,
      },
    ]);
  });
});

describe('servedIn (T013 — one status element per channel that serves the page)', () => {
  it('a category is served where it is reachable in the language', async () => {
    const w = world();
    w.categories.set(C, { live: true, paths: { [RETAIL.id]: { 'pl-PL': '/c/wiertarki' } } });
    expect(await w.resolver.servedIn({ entityType: 'category', entityId: C }, RETAIL, 'pl-PL')).toBe(true);
    expect(await w.resolver.servedIn({ entityType: 'category', entityId: C }, RETAIL, 'en-US')).toBe(false);
    expect(await w.resolver.servedIn({ entityType: 'category', entityId: C }, B2B, 'pl-PL')).toBe(false);
  });

  it('a CMS page is served where it has a link, the home page at its home address, none while cms is off', async () => {
    const w = world();
    w.cms.set(D, { slug: 'o-nas', links: { [RETAIL.id]: { 'pl-PL': '/o-nas' } } });
    w.cms.set(HOME, { slug: 'start', links: {} });
    w.homeSlug[RETAIL.id] = 'start';
    expect(await w.resolver.servedIn({ entityType: 'cms_page', entityId: D }, RETAIL, 'pl-PL')).toBe(true);
    expect(await w.resolver.servedIn({ entityType: 'cms_page', entityId: D }, B2B, 'pl-PL')).toBe(false);
    expect(await w.resolver.servedIn({ entityType: 'cms_page', entityId: HOME }, RETAIL, 'en-US')).toBe(true);
    w.present.delete('cms');
    expect(await w.resolver.servedIn({ entityType: 'cms_page', entityId: D }, RETAIL, 'pl-PL')).toBe(false);
  });

  it('a language the channel does not have is not served', async () => {
    const w = world();
    product(w, A, 'a');
    expect(await w.resolver.servedIn({ entityType: 'product', entityId: A }, RETAIL, 'de-DE')).toBe(false);
  });
});

describe('path targets — the page address lookup (T029; step 3.2, ruling OQ-1)', () => {
  const P = { entityType: 'product' as const, entityId: A };
  const productB = { entityType: 'product' as const, entityId: B };

  /** A stores `/en/p/b-en` as written; on RETAIL product B holds it as its current English address. */
  function held(path = '/en/p/b-en') {
    const w = world();
    product(w, A, 'a');
    product(w, B, 'b');
    w.row({ entityType: 'product', entityId: A, canonicalKind: 'path', canonicalPath: path });
    w.holders.set(`${RETAIL.id}|en-US|/p/b-en`, { entityType: 'product', entityId: B, class: 'live' });
    return w;
  }

  it('a path that is product B\'s current address is evaluated as B: active, verified, target B', async () => {
    const w = held();
    expect(await stateOf(w, P, RETAIL, 'en-US')).toMatchObject({
      canonical: { state: 'active', path: '/en/p/b-en', verified: true, target: productB },
      excluded: true,
    });
    expect(w.asked).toEqual([
      { type: 'product', channel: RETAIL.id, items: ['en-US|/p/b-en'] },
      { type: 'category', channel: RETAIL.id, items: ['en-US|/p/b-en'] },
      { type: 'cms_page', channel: RETAIL.id, items: ['en-US|/p/b-en'] },
    ]);
  });

  it.each([
    ['another letter case', '/en/p/B-EN', '/p/B-EN'],
    ['a trailing slash', '/en/p/b-en/', '/p/b-en'],
    ['an upper-case language prefix', '/EN/p/b-en', '/p/b-en'],
  ])('a path spelled with %s names the address of the page that holds it, and stays stored as typed', async (_what, typed, asked) => {
    const w = held(typed);
    w.holders.set(`${RETAIL.id}|en-US|${asked}`, { entityType: 'product', entityId: B, class: 'live' });
    expect((await stateOf(w, P, RETAIL, 'en-US')).canonical).toEqual({ state: 'active', path: '/en/p/b-en', verified: true, target: productB });
    expect((await w.resolver.storefront(P, RETAIL, 'en-US')).canonicalPath).toBe('/en/p/b-en');
    expect(w.rows.find((row) => row.entityId === A)?.canonicalPath).toBe(typed);
  });

  it.each([
    ['target_missing', (w: World): unknown => w.products.delete(B)],
    ['target_unavailable', (w: World): unknown => (w.products.get(B)!.live[RETAIL.id] = ['pl-PL'])],
    ['target_unavailable', (w: World): unknown => (w.products.get(B)!.visibility = 'logged_in_only')],
    ['target_noindex', (w: World): unknown => w.row({ entityType: 'product', entityId: B, robots: 'NOINDEX, FOLLOW' })],
    ['target_canonicalised', (w: World): unknown => w.row({ entityType: 'product', entityId: B, ...canonicalTo('product', id(99)) })],
    ['target_redirected', (w: World): unknown => w.redirected.add(`${RETAIL.id}|en-US|/en/p/b-en`)],
  ] as const)('every §4 reason applies to the holder: %s, with target B', async (reason, arrange) => {
    const w = held();
    arrange(w);
    expect((await stateOf(w, P, RETAIL, 'en-US')).canonical).toEqual({ state: 'inactive', reason, target: productB });
  });

  it('target_self, with the target reported, when the holder is the page itself', async () => {
    const w = held('/en/p/a-en');
    w.holders.set(`${RETAIL.id}|en-US|/p/a-en`, { entityType: 'product', entityId: A, class: 'live' });
    expect((await stateOf(w, P, RETAIL, 'en-US')).canonical).toEqual({ state: 'inactive', reason: 'target_self', target: P });
  });

  it('the home rule: a path the home CMS page holds names the home address, its own directives not consulted', async () => {
    const w = held('/start');
    w.cms.set(HOME, { slug: 'start', links: { [RETAIL.id]: {} } });
    w.homeSlug[RETAIL.id] = 'start';
    w.row({ entityType: 'cms_page', entityId: HOME, locale: 'pl-PL', robots: 'NOINDEX, FOLLOW' });
    w.holders.set(`${RETAIL.id}|pl-PL|/start`, { entityType: 'cms_page', entityId: HOME, class: 'live' });
    expect((await stateOf(w, P, RETAIL, 'pl-PL')).canonical).toEqual({
      state: 'active',
      path: '/',
      verified: true,
      target: { entityType: 'cms_page', entityId: HOME },
    });
  });

  it('the same stored path on another channel, held by no page there, is active and unverified', async () => {
    const w = held();
    expect((await stateOf(w, P, B2B, 'en-US')).canonical).toEqual({ state: 'active', path: '/en/p/b-en', verified: false, target: null });
  });

  it('a page that later takes the path there makes it verified, with no new save', async () => {
    const w = held();
    expect((await stateOf(w, P, B2B, 'en-US')).canonical).toMatchObject({ verified: false });
    w.holders.set(`${B2B.id}|en-US|/p/b-en`, { entityType: 'product', entityId: B, class: 'live' });
    // Its own address there: en-US is B2B's default language, so without a prefix.
    expect((await stateOf(w, P, B2B, 'en-US')).canonical).toEqual({ state: 'active', path: '/p/b-en', verified: true, target: productB });
    expect(w.rows.find((row) => row.entityId === A)?.canonicalPath).toBe('/en/p/b-en');
  });

  it('a former key B\'s owner keeps is target_redirected with target B, also with url_redirects off', async () => {
    const w = held();
    w.holders.set(`${RETAIL.id}|en-US|/p/b-en`, { entityType: 'product', entityId: B, class: 'former' });
    w.present.delete('url_redirects');
    expect((await stateOf(w, P, RETAIL, 'en-US')).canonical).toEqual({ state: 'inactive', reason: 'target_redirected', target: productB });
    expect(w.calls['redirects.resolve']).toBeUndefined();
    // The stored value is never rewritten.
    expect(w.rows.find((row) => row.entityId === A)?.canonicalPath).toBe('/en/p/b-en');
  });

  it('a source without the member leaves its paths unverified; the others are still asked', async () => {
    const w = held();
    w.withoutLookup.add('product');
    expect((await stateOf(w, P, RETAIL, 'en-US')).canonical).toEqual({ state: 'active', path: '/en/p/b-en', verified: false, target: null });
    expect(w.asked.map((call) => call.type)).toEqual(['category', 'cms_page']);
  });

  it('asks each source once per evaluation, for every language\'s path together; never without a path', async () => {
    const w = held();
    w.row({ entityType: 'product', entityId: A, salesChannelId: RETAIL.id, locale: 'pl-PL', canonicalKind: 'path', canonicalPath: '/p/b-pl/' });
    await w.resolver.evaluate(P, RETAIL);
    expect(w.calls).toMatchObject({ pathSources: 1, 'entitiesAtPaths:product': 1, 'entitiesAtPaths:category': 1, 'entitiesAtPaths:cms_page': 1 });
    // The lookup is asked for the path as the router reads it: no trailing slash.
    expect(w.asked[0]!.items.sort()).toEqual(['en-US|/p/b-en', 'pl-PL|/p/b-pl']);

    const bare = world();
    product(bare, A, 'a');
    bare.row({ entityType: 'product', entityId: A, ...canonicalTo('product', A) });
    await bare.resolver.evaluate(P, RETAIL);
    expect(bare.calls['pathSources']).toBeUndefined();
  });
});

describe('target_self for a path, compared as the storefront router compares paths (review of PR-1)', () => {
  const P = { entityType: 'product' as const, entityId: A };
  function withPath(path: string) {
    const w = world();
    w.products.set(A, {
      keys: { [RETAIL.id]: { 'pl-PL': 'wiertarka-ż', 'en-US': 'drill-en' } },
      live: { [RETAIL.id]: ['pl-PL', 'en-US'] },
    });
    w.row({ entityType: 'product', entityId: A, canonicalKind: 'path', canonicalPath: path });
    return w;
  }

  it.each([
    ['letter case', '/EN/p/Drill-EN', 'en-US'],
    ['a trailing slash', '/en/p/drill-en/', 'en-US'],
    ['percent-encoding', '/p/wiertarka-%C5%BC', 'pl-PL'],
    ['percent-encoding of an unreserved character', '/en/p/drill%2Den', 'en-US'],
    ['the default language\'s prefix, which the router drops', '/pl/p/wiertarka-ż', 'pl-PL'],
  ] as const)('%s: %s is the page\'s own address', async (_what, path, language) => {
    expect((await stateOf(withPath(path), P, RETAIL, language)).canonical).toEqual({ state: 'inactive', reason: 'target_self', target: null });
  });

  it('another address stays active and unverified', async () => {
    expect((await stateOf(withPath('/en/p/drill-en-2'), P, RETAIL, 'en-US')).canonical).toMatchObject({ state: 'active', verified: false });
  });
});

describe('statusWhereServed (review of PR-1 — one evaluation per channel)', () => {
  it('answers the status where the page is served, nothing where it is not, from one evaluation', async () => {
    const w = world();
    w.categories.set(C, { live: true, paths: { [RETAIL.id]: { 'pl-PL': '/c/wiertarki' } } });
    w.row({ entityType: 'category', entityId: C, locale: 'pl-PL', canonicalKind: 'path', canonicalPath: '/c/inne' });
    const status = await w.resolver.statusWhereServed({ entityType: 'category', entityId: C }, RETAIL, ['pl-PL']);
    expect(status).toEqual([
      {
        channelId: RETAIL.id,
        channelCode: 'retail',
        languageCode: 'pl-PL',
        canonical: { state: 'active', path: '/c/inne', verified: false, target: null },
        excluded: true,
        pageNoindex: false,
        isHome: false,
      },
    ]);
    expect(w.calls['rows:category']).toBe(1);
    expect(w.calls['categories.reachableStorefrontPaths:member']).toBe(1);
    expect(await w.resolver.statusWhereServed({ entityType: 'category', entityId: C }, RETAIL, ['en-US'])).toEqual([]);
    expect(await w.resolver.statusWhereServed({ entityType: 'category', entityId: C }, B2B, ['pl-PL'])).toEqual([]);
    expect(await w.resolver.statusWhereServed({ entityType: 'category', entityId: C }, RETAIL, ['de-DE'])).toEqual([]);
  });

  it('answers several languages from one evaluation, the served ones only', async () => {
    const w = world();
    w.categories.set(C, { live: true, paths: { [RETAIL.id]: { 'pl-PL': '/c/wiertarki' } } });
    const page = { entityType: 'category', entityId: C } as const;
    const status = await w.resolver.statusWhereServed(page, RETAIL, ['en-US', 'pl-PL', 'de-DE']);
    expect(status.map((element) => element.languageCode)).toEqual(['pl-PL']);
    expect(w.calls['rows:category']).toBe(1);
  });

  it('says where the page itself is kept out of search, per language (review of PR-2)', async () => {
    const w = world();
    product(w, A, 'a');
    w.row({ entityType: 'product', entityId: A, canonicalKind: 'path', canonicalPath: '/en/c/x' });
    w.row({ entityType: 'product', entityId: A, salesChannelId: RETAIL.id, locale: 'en-US', robots: 'NOINDEX, FOLLOW' });
    const status = await w.resolver.statusWhereServed({ entityType: 'product', entityId: A }, RETAIL, ['pl-PL', 'en-US']);
    expect(status.map((element) => [element.languageCode, element.canonical.state, element.pageNoindex])).toEqual([
      ['pl-PL', 'inactive', false],
      ['en-US', 'active', true],
    ]);
  });

  it('the home CMS page is served at its home address', async () => {
    const w = world();
    w.cms.set(HOME, { slug: 'start', links: {} });
    w.homeSlug[RETAIL.id] = 'start';
    expect(await w.resolver.statusWhereServed({ entityType: 'cms_page', entityId: HOME }, RETAIL, ['en-US'])).toEqual([
      { channelId: RETAIL.id, channelCode: 'retail', languageCode: 'en-US', canonical: { state: 'none' }, excluded: false, pageNoindex: false, isHome: true },
    ]);
  });
});

describe('excludedVersions — one sitemap part at once (PR-5, `sitemap-indexability.md` §2)', () => {
  const X = id(7);
  const Y = id(8);
  const Z = id(9);

  /** Four products in one part, three of them holding a directive of a different kind. */
  function part() {
    const w = world();
    for (const [pid, name] of [[A, 'a'], [B, 'b'], [X, 'x'], [Y, 'y'], [Z, 'z']] as const) product(w, pid, name);
    w.categories.set(C, { live: true, paths: { [RETAIL.id]: { 'pl-PL': '/c/wiertarki', 'en-US': '/c/drills' } } });
    // A names B (in the part, no row of its own); X names a category; Y names a path Z holds; Z names nothing.
    w.row({ entityType: 'product', entityId: A, ...canonicalTo('product', B) });
    w.row({ entityType: 'product', entityId: X, ...canonicalTo('category', C) });
    w.row({ entityType: 'product', entityId: Y, salesChannelId: RETAIL.id, locale: 'en-US', canonicalKind: 'path', canonicalPath: '/en/p/z-en' });
    w.holders.set(`${RETAIL.id}|en-US|/p/z-en`, { entityType: 'product', entityId: Z, class: 'live' });
    return w;
  }

  it('answers every page of the part as its own evaluation does, and nothing for a page with none excluded', async () => {
    const w = part();
    const excluded = await w.resolver.excludedVersions('product', [A, B, X, Y, Z], RETAIL);
    expect([...excluded.entries()].sort()).toEqual([
      [A, ['pl-PL', 'en-US']],
      [X, ['pl-PL', 'en-US']],
      [Y, ['en-US']],
    ]);
    for (const pid of [A, B, X, Y, Z]) {
      const single = await part().resolver.evaluate({ entityType: 'product', entityId: pid }, RETAIL);
      expect(excluded.get(pid) ?? [], pid).toEqual(single.excludedLanguages);
    }
  });

  it('reads the part once for rows, each owner once per target type, each source once and the redirects once', async () => {
    const w = part();
    await w.resolver.excludedVersions('product', [A, B, X, Y], RETAIL);
    expect(w.calls).toEqual({
      // The part's rows, then those of the one product target outside it (Z, named through its path).
      'rows:product': 2,
      'rows:category': 1,
      'products.findByIds': 1,
      'products.effectiveKeys': 1,
      'products.describeChannelAvailability': 1,
      'categories.findByIds': 1,
      'categories.reachableStorefrontPaths:member': 1,
      pathSources: 1,
      'entitiesAtPaths:product': 1,
      'entitiesAtPaths:category': 1,
      'entitiesAtPaths:cms_page': 1,
      'redirects.resolve': 1,
      'redirects.redirectSources': 1,
    });
  });

  it('a part with no directive stored costs one rows read and nothing else', async () => {
    const w = world();
    product(w, A, 'a');
    product(w, B, 'b');
    w.cms.set(D, { slug: 'o-nas', links: { [RETAIL.id]: { 'pl-PL': '/o-nas' } } });
    w.homeSlug[RETAIL.id] = 'o-nas';
    expect((await w.resolver.excludedVersions('product', [A, B], RETAIL)).size).toBe(0);
    expect((await w.resolver.excludedVersions('cms_page', [D], RETAIL)).size).toBe(0);
    expect(w.calls).toEqual({ 'rows:product': 1, 'rows:cms_page': 1 });
    expect((await w.resolver.excludedVersions('product', [], RETAIL)).size).toBe(0);
    expect(w.calls).toEqual({ 'rows:product': 1, 'rows:cms_page': 1 });
  });

  it('a path a source answers as a page kept out of search is not active: the version stays listed', async () => {
    const w = part();
    w.row({ entityType: 'product', entityId: Z, robots: 'NOINDEX, FOLLOW' });
    expect((await w.resolver.excludedVersions('product', [Y], RETAIL)).has(Y)).toBe(false);
    // With Z in the same part, its value is read from the part's rows, with the same answer.
    const inPart = part();
    inPart.row({ entityType: 'product', entityId: Z, robots: 'NOINDEX, FOLLOW' });
    const both = await inPart.resolver.excludedVersions('product', [Y, Z], RETAIL);
    expect([...both.entries()]).toEqual([[Z, ['pl-PL', 'en-US']]]);
    expect(inPart.calls['rows:product']).toBe(1);
    // Without the value, Y's English version is excluded.
    expect((await part().resolver.excludedVersions('product', [Y], RETAIL)).get(Y)).toEqual(['en-US']);
  });

  it('a page of the part kept out of search by its own value is not a target another page of it can name', async () => {
    const w = part();
    w.row({ entityType: 'product', entityId: B, robots: 'NOINDEX, FOLLOW' });
    const excluded = await w.resolver.excludedVersions('product', [A, B], RETAIL);
    expect(excluded.get(B)).toEqual(['pl-PL', 'en-US']);
    expect(excluded.has(A)).toBe(false);
    expect(w.calls['rows:product']).toBe(1);
  });

  it('the home CMS page stays listed whatever its directives say', async () => {
    const w = world();
    w.cms.set(HOME, { slug: 'start', links: { [RETAIL.id]: { 'pl-PL': '/start' } } });
    w.cms.set(D, { slug: 'o-nas', links: { [RETAIL.id]: { 'pl-PL': '/o-nas', 'en-US': '/about' } } });
    w.homeSlug[RETAIL.id] = 'start';
    w.row({ entityType: 'cms_page', entityId: HOME, locale: 'pl-PL', robots: 'NOINDEX, FOLLOW' });
    w.row({ entityType: 'cms_page', entityId: D, locale: 'en-US', robots: 'NOINDEX, FOLLOW' });
    const excluded = await w.resolver.excludedVersions('cms_page', [HOME, D], RETAIL);
    expect([...excluded.entries()]).toEqual([[D, ['en-US']]]);
    expect(w.calls['cms.findByIds']).toBe(1);
  });
});
