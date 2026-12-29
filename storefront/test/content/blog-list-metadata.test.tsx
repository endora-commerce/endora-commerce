import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Metadata } from 'next';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * The head of the blog's lists, as a crawler reads it: `hreflang` names each language's own
 * address (the operator may set another blog prefix per language, and the prefix swapped is an
 * address that redirects), and no two pages of a list share a title or a description.
 */

const PL = { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true };
const EN = { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false };
const server = vi.hoisted(() => ({ locale: 'pl-PL' }));
const category = vi.hoisted(() => ({ metaDescription: null as string | null }));
const readBlogRouting = vi.hoisted(() => vi.fn());

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: { locale: server.locale, salesChannelCode: 'web' },
    locale: server.locale,
    urlState: { languages: [PL, EN], aliases: [], current: server.locale },
  }),
}));
vi.mock('../../lib/blog/blog-routing', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/blog/blog-routing')>()),
  readBlogRouting,
}));
const here = (path: string): string => (server.locale === 'pl-PL' ? `/pl/aktualnosci${path}` : `/en/news${path}`);
vi.mock('../../lib/api/blog', () => ({
  getBlogIndex: async () => ({ url: here('') }),
  getBlogTagByCode: async () => ({ tag: { name: 'DIY', url: here('/tag/diy') } }),
  getBlogBySlug: async () => ({
    kind: 'category',
    category: {
      name: 'Porady',
      metaTitle: null,
      metaDescription: category.metaDescription,
      metaKeywords: null,
      url: here('/porady'),
      alternates: { languages: { 'pl-PL': '/pl/aktualnosci/porady', 'en-US': '/en/news/tips' }, xDefault: '/aktualnosci/porady' },
    },
  }),
  getBlogRelatedProducts: async () => [],
}));

const { generateMetadata } = await import('../../app/blog/[[...slug]]/page');

function head(slug: string[] | undefined, page?: string): Promise<Metadata> {
  return generateMetadata({
    params: Promise.resolve(slug ? { slug } : {}),
    searchParams: Promise.resolve(page === undefined ? {} : { page }),
  });
}

beforeEach(() => {
  server.locale = 'pl-PL';
  category.metaDescription = null;
  readBlogRouting.mockReset().mockResolvedValue({
    defaultPrefix: 'blog',
    prefixes: { 'pl-PL': 'aktualnosci', 'en-US': 'news' },
    formerPrefixes: [],
  });
});

describe('the languages a blog list names', () => {
  it.each([
    ['the index', undefined, ''],
    ['a tag', ['tag', 'diy'], '/tag/diy'],
  ])('%s: each language under its own blog prefix, from either language', async (_name, slug, rest) => {
    const languages = { 'pl-PL': `/pl/aktualnosci${rest}`, 'en-US': `/en/news${rest}`, 'x-default': `/aktualnosci${rest}` };
    expect((await head(slug)).alternates).toEqual({ canonical: `/pl/aktualnosci${rest}`, languages });
    server.locale = 'en-US';
    expect((await head(slug)).alternates).toEqual({ canonical: `/en/news${rest}`, languages });
  });

  it('page 2 on names itself and no other language', async () => {
    for (const [slug, path] of [[undefined, ''], [['tag', 'diy'], '/tag/diy'], [['porady'], '/porady']] as const) {
      expect((await head(slug as string[] | undefined, '2')).alternates).toEqual({ canonical: `/pl/aktualnosci${path}?page=2` });
    }
  });

  it('falls back to the page\'s own path when the blog routing cannot be read', async () => {
    readBlogRouting.mockResolvedValue(null);
    expect((await head(undefined)).alternates?.languages).toEqual({
      'pl-PL': '/pl/aktualnosci',
      'en-US': '/en/aktualnosci',
      'x-default': '/aktualnosci',
    });
  });
});

describe('the titles of a list\'s pages', () => {
  it.each([
    [undefined, 'Blog'],
    [['tag', 'diy'], '#DIY — Blog'],
    [['porady'], 'Porady — Blog'],
  ])('%s carries its page number from page 2 on', async (slug, title) => {
    expect((await head(slug)).title).toBe(`${title} · Industria`);
    expect((await head(slug, '1')).title).toBe(`${title} · Industria`);
    expect((await head(slug, '2')).title).toBe(`${title} – strona 2 · Industria`);
    server.locale = 'en-US';
    expect((await head(slug, '3')).title).toBe(`${title} – page 3 · Industria`);
  });
});

describe('the descriptions of a list\'s pages (specs/221-numbered-pagination/ FR-023)', () => {
  it.each([
    ['the index', undefined],
    ['a tag', ['tag', 'diy']],
  ])('%s: the shop\'s sentence, with its page number from page 2 on', async (_name, slug) => {
    // Page 1 names none, so the layout's stands.
    expect(await head(slug)).not.toHaveProperty('description');
    expect(await head(slug, '1')).not.toHaveProperty('description');
    expect((await head(slug, '2')).description).toBe(`${tForLocale('pl-PL')('chrome.layout.description')} – strona 2`);
    server.locale = 'en-US';
    expect((await head(slug, '3')).description).toBe(`${tForLocale('en-US')('chrome.layout.description')} – page 3`);
  });

  it('a category: its own with the page number, or none on every page', async () => {
    category.metaDescription = 'Porady o wierceniu.';
    expect((await head(['porady'])).description).toBe('Porady o wierceniu.');
    expect((await head(['porady'], '2')).description).toBe('Porady o wierceniu. – strona 2');
    category.metaDescription = null;
    // `null`, not absent: absent would let the layout's sentence in.
    expect((await head(['porady'])).description).toBeNull();
    expect((await head(['porady'], '2')).description).toBeNull();
  });
});

it.each([['the index', undefined], ['a tag', ['tag', 'diy']], ['a category', ['porady']]])('%s: a malformed page number is not indexed', async (_name, slug) => {
  for (const page of ['x', '7abc', '0']) expect((await head(slug, page)).robots, page).toEqual({ index: false, follow: false });
});
