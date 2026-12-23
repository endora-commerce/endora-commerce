import { describe, expect, it } from 'vitest';
import {
  buildRedirectMap,
  isRedirectSource,
  type CompiledRedirectMap,
  type RedirectRuleDescriptor,
  type SitemapCandidate,
  type UrlRedirectMapPort,
} from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { manifest } from '../../manifest.js';
import { SitemapRedirectsUnreadableError, createSitemapRedirectFilter } from './sitemap-redirect-filter.js';

/**
 * `specs/213-url-redirects/` T058 — the backend sitemap omits every address a **public** redirect
 * rule in force on the channel would redirect, per language (FR-038, research R-11), and asks
 * `urlRedirectMapPort.redirectSources` only after `url_redirects` is effectively present. A live
 * page that is a lazy rule's source stays listed (ruling R2): the public map never holds that rule,
 * so the port answers `false` for it.
 */

const CHANNEL_ID = '21300000-0000-4000-8000-00000000c0de';
const CHANNEL = {
  id: CHANNEL_ID,
  code: 'web',
  name: { 'en-US': 'Web' },
  defaultLanguage: 'en-US',
  languages: ['en-US', 'pl-PL'],
  // The default language unprefixed, Polish under `/pl`.
  prefixDefaultLanguage: false,
  active: true,
  systemDefault: true,
};
const ORIGIN = 'https://shop.test';

// --- A public map, built with the published matcher's own builder -------------------------

let seq = 0;
function rule(source: string, overrides: Partial<RedirectRuleDescriptor> = {}): RedirectRuleDescriptor {
  seq += 1;
  return {
    id: `rule-${seq}`,
    scope: 'channel',
    matchType: 'exact',
    sourcePath: source,
    sourceQuery: [],
    languageCode: null,
    status: 301,
    queryHandling: 'ignore',
    keepRemainder: false,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(),
    target: { kind: 'path', path: '/elsewhere' },
    ...overrides,
  };
}

/** The public tier of the fixture channel: what `url_redirects` would serve the storefront. */
const PUBLIC_MAP: CompiledRedirectMap = buildRedirectMap(
  { channelId: CHANNEL_ID, revision: 1, caseSensitive: false, notFoundLog: false, allowedHosts: [], languages: CHANNEL.languages },
  [
    // An "always" rule over a live product's address in Polish only (a language rule).
    rule('/p/wiertarka', { languageCode: 'pl-PL' }),
    // An "always" rule over a live category's raw address.
    rule('/c/narzedzia'),
    // An "always" rule over a live CMS page in English.
    rule('/about-us', { languageCode: 'en-US' }),
    // A pattern covering a live category's raw address.
    rule('/c/*-old', { matchType: 'pattern' }),
    // A prefix covering a live category subtree in Polish (raw address).
    rule('/pl/c/ogrod', { matchType: 'prefix' }),
  ],
);

/** The request a candidate stands for, as `url_redirects` reads one. */
function requestOf(item: SitemapCandidate) {
  if (item.languageCode === null) return { rawPath: item.rawPath, search: '', language: null };
  const logical = item.logicalPath === '/' ? '' : item.logicalPath;
  const prefix = item.rawPath.endsWith(logical) ? item.rawPath.slice(0, item.rawPath.length - logical.length) : '';
  return { rawPath: item.rawPath, search: '', language: { code: item.languageCode, logicalPath: item.logicalPath, prefix } };
}

/** A stand-in for `urlRedirectMapPort` over the public map, recording what it was asked. */
function mapPort(map: CompiledRedirectMap = PUBLIC_MAP) {
  const asked: Array<{ channelId: string; items: readonly SitemapCandidate[] }> = [];
  const port: Pick<UrlRedirectMapPort, 'redirectSources'> = {
    redirectSources: async (channelId, items) => {
      asked.push({ channelId, items });
      return items.map((item) => isRedirectSource(map, requestOf(item)));
    },
  };
  return { port, asked };
}

// --- The filter on its own ---------------------------------------------------------------

describe('the sitemap redirect filter (213 T058)', () => {
  const entry = (languageCode: string | null, logicalPath: string, rawPath: string) => ({
    loc: `${ORIGIN}${rawPath}`,
    address: { languageCode, logicalPath, rawPath },
  });

  it('omits, per language, every entry the port answers true for, and keeps the order of the rest', async () => {
    const { port, asked } = mapPort();
    const filter = createSitemapRedirectFilter({ isPresent: () => true, redirects: port });
    const entries = [
      entry('en-US', '/p/wiertarka', '/p/wiertarka'),
      entry('pl-PL', '/p/wiertarka', '/pl/p/wiertarka'),
      entry('en-US', '/c/narzedzia', '/c/narzedzia'),
      entry('pl-PL', '/c/narzedzia', '/pl/c/narzedzia'),
      entry('en-US', '/about-us', '/about-us'),
      entry('pl-PL', '/c/tools-old', '/pl/c/tools-old'),
      entry('en-US', '/c/tools-old', '/c/tools-old'),
      entry('pl-PL', '/c/ogrod/grabie', '/pl/c/ogrod/grabie'),
      entry('en-US', '/c/ogrod/grabie', '/c/ogrod/grabie'),
      // A blog address: the filter is the same whatever kind of page the address is.
      entry('en-US', '/blog/old-post', '/blog/old-post'),
      entry('en-US', '/kept', '/kept'),
    ];
    const kept = await filter(CHANNEL_ID, entries);
    expect(kept.map((e) => e.address.rawPath)).toEqual([
      // The Polish product rule leaves the English address of the same product listed.
      '/p/wiertarka',
      // The raw `/c/narzedzia` rule matches the unprefixed address only.
      '/pl/c/narzedzia',
      // `/c/*-old` is a raw pattern: the Polish address is `/pl/c/tools-old`, which it does not cover.
      '/pl/c/tools-old',
      // `/pl/c/ogrod` covers the Polish subtree, not the English one.
      '/c/ogrod/grabie',
      '/blog/old-post',
      '/kept',
    ]);
    // One batched question per generation, on the channel being generated.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.channelId).toBe(CHANNEL_ID);
    expect(asked[0]!.items).toEqual(entries.map((e) => e.address));
  });

  it('omits a blog address an "always" rule covers', async () => {
    const map = buildRedirectMap(
      { channelId: CHANNEL_ID, revision: 1, caseSensitive: false, notFoundLog: false, allowedHosts: [], languages: CHANNEL.languages },
      [rule('/blog/old-post')],
    );
    const filter = createSitemapRedirectFilter({ isPresent: () => true, redirects: mapPort(map).port });
    const kept = await filter(CHANNEL_ID, [entry('en-US', '/blog/old-post', '/blog/old-post'), entry('en-US', '/blog/new', '/blog/new')]);
    expect(kept.map((e) => e.address.rawPath)).toEqual(['/blog/new']);
  });

  it('lists a live page that is a lazy rule\'s source: the port answers false for it (ruling R2)', async () => {
    // The lazy rule is not in the public map, so the port, which reads that map alone, says false.
    const { port } = mapPort();
    const filter = createSitemapRedirectFilter({ isPresent: () => true, redirects: port });
    const kept = await filter(CHANNEL_ID, [entry('en-US', '/c/hidden-rule-over-me', '/c/hidden-rule-over-me')]);
    expect(kept).toHaveLength(1);
  });

  it('with url_redirects absent omits nothing and never touches the port', async () => {
    const order: string[] = [];
    const redirects = new Proxy({} as Pick<UrlRedirectMapPort, 'redirectSources'>, {
      get: (_target, property) => {
        order.push(`port.${String(property)}`);
        throw new Error('the port was resolved while url_redirects is absent');
      },
    });
    const filter = createSitemapRedirectFilter({
      isPresent: () => {
        order.push('isPresent');
        return false;
      },
      redirects,
    });
    const entries = [entry('en-US', '/c/narzedzia', '/c/narzedzia'), entry('pl-PL', '/c/narzedzia', '/pl/c/narzedzia')];
    const kept = await filter(CHANNEL_ID, entries);
    expect(kept).toEqual(entries);
    expect(order).toEqual(['isPresent']);
  });

  it('asks presence first, then the port — and lets the port\'s refusal through untouched', async () => {
    const order: string[] = [];
    const refusal = new ModuleDisabledError('url_redirects');
    const filter = createSitemapRedirectFilter({
      isPresent: () => {
        order.push('isPresent');
        return true;
      },
      redirects: {
        redirectSources: async () => {
          order.push('port.redirectSources');
          throw refusal;
        },
      },
    });
    await expect(filter(CHANNEL_ID, [entry('en-US', '/x', '/x')])).rejects.toBe(refusal);
    expect(order).toEqual(['isPresent', 'port.redirectSources']);
  });

  it('says that the rules could not be read when the port fails, with the cause', async () => {
    const cause = new Error('connection refused');
    const filter = createSitemapRedirectFilter({ isPresent: () => true, redirects: { redirectSources: async () => Promise.reject(cause) } });
    const failure = await filter(CHANNEL_ID, [entry('en-US', '/x', '/x')]).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SitemapRedirectsUnreadableError);
    expect((failure as Error).cause).toBe(cause);
    expect((failure as Error).message).not.toContain('refused');
  });

  it('asks nothing for an empty sitemap', async () => {
    const { port, asked } = mapPort();
    const filter = createSitemapRedirectFilter({ isPresent: () => true, redirects: port });
    expect(await filter(CHANNEL_ID, [])).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe('seo manifest — URL redirects edge (213 T061, contracts/events-and-ports.md §5)', () => {
  it('declares urlRedirectMapPort degrades-without, with the sentence the operator reads', () => {
    const edge = manifest.nonBindingDependencies?.find((d) => d.name === 'urlRedirectMapPort');
    expect(edge).toMatchObject({
      moduleId: 'url_redirects',
      kind: 'degrades-without',
      whenAbsent: 'Sitemaps list every address as before; nothing redirects while URL redirects is off.',
    });
    // Independent switches (ruling OQ-1): no binding edge either way.
    expect(manifest.dependencies).not.toContain('url_redirects');
  });
});
