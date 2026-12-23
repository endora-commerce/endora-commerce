import type { SitemapEntity } from '@endora-commerce/contracts';
import { describe, expect, it, vi } from 'vitest';
import { ListedAddresses, SitemapPipeline, everyPageIndexable, type SitemapIndexability } from './sitemap-pipeline.js';

/** `specs/217-sitemap-index/research.md` R-6, steps 3 – 5, on one entity in three languages. */
const page: SitemapEntity = {
  key: 'a',
  entityId: 'a',
  entries: ['pl-PL', 'en-US', 'de-DE'].map((languageCode) => {
    const prefix = languageCode === 'pl-PL' ? '' : `/${languageCode.slice(0, 2)}`;
    return { languageCode, path: `${prefix}/w/a`, logicalPath: '/w/a', lastModified: null };
  }),
  xDefaultPath: '/w/a',
};

const filter = async (over: { redirected?: string; unlisted?: string; listed?: string; defaultLanguage?: string }, entity = page) => {
  const indexability: SitemapIndexability =
    over.unlisted === undefined
      ? everyPageIndexable
      : async ({ entities }) => new Set(entities.flatMap((entity) => entity.entries).filter((entry) => entry.path === over.unlisted));
  const pipeline = new SitemapPipeline({
    redirectFilter: async (_channel, candidates) => candidates.filter((c) => c.address.rawPath !== over.redirected),
    indexability,
    log: { warn: vi.fn() },
  });
  const listed = new ListedAddresses();
  if (over.listed !== undefined) listed.add(`https://shop.test${over.listed}`, 'gadgets');
  const channel = {
    id: 'c',
    code: 'c',
    defaultLanguage: over.defaultLanguage ?? 'pl-PL',
    languages: [{ languageCode: 'pl-PL', prefix: null }, { languageCode: 'en-US', prefix: 'en' }, { languageCode: 'de-DE', prefix: 'de' }],
  };
  return pipeline.filter({ channel, origin: 'https://shop.test', type: 'widgets', listed }, [entity]);
};

describe('the x-default of a page that keeps some of its versions', () => {
  it.each([
    ['a redirect rule', { redirected: '/w/a' }],
    ['a robots value', { unlisted: '/w/a' }],
    ['an address listed already', { listed: '/w/a' }],
  ])('goes with the default language’s version, left out for %s', async (_why, over) => {
    const [kept] = await filter(over);
    expect(kept!.entries.map((entry) => entry.path)).toEqual(['/en/w/a', '/de/w/a']);
    expect(kept!.xDefaultPath).toBeNull();
  });

  it('goes with it whatever the case of the channel’s language tag', async () => {
    // The address differs from the version's own, so only the language tells whose x-default it is.
    const [kept] = await filter({ unlisted: '/w/a', defaultLanguage: 'pl-pl' }, { ...page, xDefaultPath: '/w/a-default' });
    expect(kept!.xDefaultPath).toBeNull();
  });

  it('stays when another language’s version is left out, and when none is', async () => {
    expect((await filter({ redirected: '/en/w/a' }))[0]).toMatchObject({ entries: [{ languageCode: 'pl-PL' }, { languageCode: 'de-DE' }], xDefaultPath: '/w/a' });
    expect((await filter({}))[0]).toEqual(page);
  });
});
