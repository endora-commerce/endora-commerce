import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { SitemapEntity, SitemapSourceChannel, SitemapSourceRange } from '@endora-commerce/contracts';
import type { ResolvedBlogSettings } from './blog-settings-resolver.js';
import { createBlogSitemapSource } from './blog-sitemap-source.js';

/**
 * `specs/217-sitemap-index/` T045 (ruling OQ-8, `contracts/sitemap-sources.md` §2) — what the `blog`
 * source makes of the rows it reads: the blog index, the categories and the posts, in key order, per
 * channel language under that language's blog prefix, with alternates and the owner's times; nothing
 * for a channel without blog routing; never a tag page or a `?page=N` listing. Which rows qualify
 * (published, active, assigned, not deleted) is the SQL's, held over the database by
 * `backend/test/integration/seo/sitemap-sources.test.ts`.
 */

const day = (d: number) => new Date(Date.UTC(2026, 0, d, 12));
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const C1 = id(1);
const C2 = id(2);
const P1 = id(3);
const P2 = id(4);

interface Row {
  id: string;
  slug: string;
  updated_at: Date;
  published_at?: Date | null;
  languages: string[];
}
const categories: Row[] = [
  { id: C1, slug: 'cat-one', updated_at: day(3), languages: [] },
  { id: C2, slug: 'cat-two', updated_at: day(4), languages: ['pl-PL'] },
];
const posts: Row[] = [
  { id: P1, slug: 'post-one', updated_at: day(5), published_at: day(7), languages: ['pl-PL', 'en-US'] },
  { id: P2, slug: 'post-two', updated_at: day(9), published_at: day(2), languages: ['en-us'] },
];
const keys = [{ kind: 'post', id: P1, language: 'en-US', key: 'drills' }];

const channel: SitemapSourceChannel = {
  id: 'channel-1',
  code: 'web',
  defaultLanguage: 'pl-PL',
  languages: [
    { languageCode: 'pl-PL', prefix: null },
    { languageCode: 'en-US', prefix: 'en' },
  ],
};
const settings = (over: Partial<ResolvedBlogSettings> = {}): ResolvedBlogSettings => ({
  enabled: true,
  urlPrefix: 'blog',
  urlPrefixByLanguage: { 'en-US': 'news' },
  latestCount: 5,
  postsPerPage: 12,
  ...over,
});

/** Answers the source's statements from the rows above, with the range and limit applied as SQL would. */
function fakeEm(seen: string[]) {
  const page = (rows: Row[], params: unknown[]) => {
    const [channelId, after, , before, , limit] = params as [string, string | null, unknown, string | null, unknown, number];
    expect(channelId).toBe(channel.id);
    return rows
      .filter((r) => (after === null || r.id > after) && (before === null || r.id < before))
      .slice(0, limit)
      .map((r) => ({ ...r, languages: JSON.parse(JSON.stringify(r.languages)) }));
  };
  return {
    async execute(sql: string, params: unknown[] = []) {
      if (/from blog_url_keys/.test(sql)) {
        seen.push('keys');
        const [kind, ...rest] = params as string[];
        const language = rest.pop()!;
        return keys
          .filter((k) => k.kind === kind && rest.includes(k.id) && k.language.toLowerCase() === language.toLowerCase())
          .map((k) => ({ id: k.id, key: k.key }));
      }
      if (/group by/.test(sql)) {
        seen.push('index');
        const newest = new Map<string, Date>();
        for (const post of posts) {
          const at = new Date(Math.max(post.updated_at.getTime(), post.published_at?.getTime() ?? 0));
          for (const language of post.languages) if ((newest.get(language)?.getTime() ?? 0) < at.getTime()) newest.set(language, at);
        }
        return [...newest].map(([language, at]) => ({ language, at }));
      }
      if (/from blog_categories c/.test(sql)) {
        seen.push('categories');
        return page(categories, params);
      }
      if (/from blog_posts p/.test(sql)) {
        seen.push('posts');
        return page(posts, params);
      }
      throw new Error(`unexpected statement: ${sql}`);
    },
  } as unknown as EntityManager;
}

function source(over: Partial<ResolvedBlogSettings> = {}, seen: string[] = []) {
  return createBlogSitemapSource({ emFactory: () => fakeEm(seen), settings: { getResolved: async () => settings(over) } });
}

async function listAll(limit: number, range: SitemapSourceRange = { after: null, before: null }) {
  const blog = source();
  const pages: SitemapEntity[][] = [];
  let after = range.after;
  for (let i = 0; i < 20; i += 1) {
    const answer = await blog.list(channel, { after, before: range.before }, limit);
    pages.push([...answer.entities]);
    if (answer.next === null) return pages;
    after = answer.next;
  }
  throw new Error('the source never ended');
}

const summary = (entity: SitemapEntity) => ({
  key: entity.key,
  entityId: entity.entityId,
  xDefaultPath: entity.xDefaultPath,
  entries: entity.entries.map((e) => [e.languageCode, e.path, e.logicalPath, e.lastModified?.toISOString() ?? null]),
});

describe('the blog sitemap source', () => {
  it('is the `blog` type, contributed by `blog`, with no page directive of its own', () => {
    const blog = source();
    expect([blog.type, blog.contributorModuleId, blog.seoEntityType]).toEqual(['blog', 'blog', undefined]);
  });

  it('lists the categories, the index and the posts, in key order, per language under its prefix', async () => {
    const [all] = await listAll(100);
    expect(all!.map(summary)).toEqual([
      {
        key: `c:${C1}`,
        entityId: C1,
        xDefaultPath: '/blog/cat-one',
        entries: [
          ['pl-PL', '/blog/cat-one', '/blog/cat-one', day(3).toISOString()],
          ['en-US', '/en/news/cat-one', '/news/cat-one', day(3).toISOString()],
        ],
      },
      {
        key: `c:${C2}`,
        entityId: C2,
        xDefaultPath: '/blog/cat-two',
        entries: [['pl-PL', '/blog/cat-two', '/blog/cat-two', day(4).toISOString()]],
      },
      {
        key: 'index',
        entityId: 'index',
        xDefaultPath: '/blog',
        entries: [
          ['pl-PL', '/blog', '/blog', day(7).toISOString()],
          ['en-US', '/en/news', '/news', day(9).toISOString()],
        ],
      },
      {
        key: `p:${P1}`,
        entityId: P1,
        xDefaultPath: '/blog/post-one',
        entries: [
          ['pl-PL', '/blog/post-one', '/blog/post-one', day(7).toISOString()],
          ['en-US', '/en/news/drills', '/news/drills', day(7).toISOString()],
        ],
      },
      {
        key: `p:${P2}`,
        entityId: P2,
        xDefaultPath: null,
        entries: [['en-US', '/en/news/post-two', '/news/post-two', day(9).toISOString()]],
      },
    ]);
    const paths = all!.flatMap((entity) => entity.entries.map((entry) => entry.path));
    expect(paths.filter((path) => path.includes('/tag/') || path.includes('?'))).toEqual([]);
  });

  it('pages through the same list, and answers a range between two keys', async () => {
    const pages = await listAll(2);
    expect(pages.map((page) => page.map((entity) => entity.key))).toEqual([
      [`c:${C1}`, `c:${C2}`],
      ['index', `p:${P1}`],
      [`p:${P2}`],
    ]);
    const [between] = await listAll(10, { after: `c:${C1}`, before: `p:${P2}` });
    expect(between!.map((entity) => entity.key)).toEqual([`c:${C2}`, 'index', `p:${P1}`]);
    const [none] = await listAll(10, { after: 'index', before: `p:${P1}` });
    expect(none).toEqual([]);
  });

  it('dates the index by none of its posts when it lists none', async () => {
    const blog = createBlogSitemapSource({
      emFactory: () =>
        ({
          execute: async (sql: string) => (/group by/.test(sql) ? [] : []),
        }) as unknown as EntityManager,
      settings: { getResolved: async () => settings() },
    });
    const { entities, next } = await blog.list(channel, { after: null, before: null }, 10);
    expect(next).toBeNull();
    expect(entities.map(summary)).toEqual([
      {
        key: 'index',
        entityId: 'index',
        xDefaultPath: '/blog',
        entries: [
          ['pl-PL', '/blog', '/blog', null],
          ['en-US', '/en/news', '/news', null],
        ],
      },
    ]);
  });

  it('lists nothing, and reads nothing, on a channel without blog routing', async () => {
    const seen: string[] = [];
    const answer = await source({ enabled: false }, seen).list(channel, { after: null, before: null }, 10);
    expect(answer).toEqual({ entities: [], next: null });
    expect(seen).toEqual([]);
  });
});
