import type { EntityManager } from '@mikro-orm/postgresql';
import {
  blogDefaultPath,
  blogPath,
  createSitemapChangeRelay,
  latestModified,
  sameLanguage,
  sitemapChannelUrlFacts,
  type BlogPathView,
  type BlogUrlKeyEntityKind,
  type SitemapChange,
  type SitemapEntity,
  type SitemapEntry,
  type SitemapSource,
  type SitemapSourceChannel,
  type SitemapSourceRange,
} from '@endora-commerce/contracts';
import type { BlogSettingsResolver, ResolvedBlogSettings } from './blog-settings-resolver.js';
import { prefixFor } from './blog-storefront-resolver.js';
import { effectiveKeys } from './blog-url-keys.js';

/**
 * The `blog` sitemap source (`specs/217-sitemap-index/contracts/sitemap-sources.md` §2, ruling OQ-8):
 * on a channel with blog routing, the blog index, every category and every post the storefront
 * serves there — a category enabled, a post published **and** active, each assigned to the channel
 * and not deleted, as `blog-storefront-resolver.ts` reads them — per channel language the entity is
 * in, under that language's blog prefix. Never a tag page or a `?page=N` listing.
 *
 * Keys: `c:<categoryId>`, `index`, `p:<postId>`, in that (text) order.
 */

export interface BlogSitemapSource extends SitemapSource {
  /** Report a change of the blog; reaches nobody while `seo` is not composed. */
  notify(change: SitemapChange): void;
}

export interface BlogSitemapSourceDeps {
  readonly emFactory: () => EntityManager;
  readonly settings: Pick<BlogSettingsResolver, 'getResolved'>;
}

/** `blog.content_changed.v1` → the whole type, on the channels it names (every channel without them). */
export function reportBlogSitemapChange(source: Pick<BlogSitemapSource, 'notify'>, payload: unknown): void {
  const ids = (payload as { salesChannelIds?: unknown } | null)?.salesChannelIds;
  source.notify({ salesChannelIds: Array.isArray(ids) ? (ids as string[]) : null, entityIds: null });
}

const INDEX_KEY = 'index';

interface EntityRow {
  id: string;
  slug: string;
  updated_at: Date | string;
  published_at?: Date | string | null;
  /** The languages assigned to it; a category with none is in every language. */
  languages: string[] | null;
}

type Raw = { key: string; kind: 'index' } | { key: string; kind: BlogUrlKeyEntityKind; row: EntityRow };

/**
 * The range bounds are text, which the primary key index cannot serve, so each page sorts every
 * matching row: a sort of a blog's posts, not of a catalogue's products.
 */
const KIND = {
  category: {
    prefix: 'c:',
    sql: `select c.id::text as id, c.slug, c.updated_at,
                 (select jsonb_agg(l.language) from blog_category_languages l where l.blog_category_id = c.id) as languages
            from blog_categories c
           where c.deleted_at is null and c.enabled = true
             and exists (select 1 from blog_category_sales_channels s
                          where s.blog_category_id = c.id and s.sales_channel_id = ? and s.deleted_at is null)
             and (?::text is null or c.id::text collate "C" > ?) and (?::text is null or c.id::text collate "C" < ?)
           order by c.id asc limit ?`,
  },
  post: {
    prefix: 'p:',
    sql: `select p.id::text as id, p.slug, p.updated_at, p.published_at,
                 (select jsonb_agg(l.language) from blog_post_languages l where l.blog_post_id = p.id) as languages
            from blog_posts p
           where p.deleted_at is null and p.status = 'published' and p.active = true
             and exists (select 1 from blog_post_sales_channels s
                          where s.blog_post_id = p.id and s.sales_channel_id = ? and s.deleted_at is null)
             and (?::text is null or p.id::text collate "C" > ?) and (?::text is null or p.id::text collate "C" < ?)
           order by p.id asc limit ?`,
  },
} as const;

/** The id bounds of one key prefix within `range`; `null` when the range holds no key of it. */
function idBounds(prefix: string, range: SitemapSourceRange): { after: string | null; before: string | null } | null {
  let after: string | null = null;
  let before: string | null = null;
  if (range.after !== null) {
    if (range.after.startsWith(prefix)) after = range.after.slice(prefix.length);
    else if (range.after > prefix) return null;
  }
  if (range.before !== null) {
    if (range.before.startsWith(prefix)) before = range.before.slice(prefix.length);
    else if (range.before <= prefix) return null;
  }
  return { after, before };
}

const inRange = (key: string, range: SitemapSourceRange) =>
  (range.after === null || key > range.after) && (range.before === null || key < range.before);

/** The newest time of the posts the index lists, per language they are in. */
async function newestPostPerLanguage(em: EntityManager, channelId: string): Promise<Array<{ language: string; at: Date | string | null }>> {
  return em.execute(
    `select l.language, max(greatest(p.updated_at, p.published_at)) as at
       from blog_posts p
       join blog_post_languages l on l.blog_post_id = p.id
      where p.deleted_at is null and p.status = 'published' and p.active = true
        and exists (select 1 from blog_post_sales_channels s
                     where s.blog_post_id = p.id and s.sales_channel_id = ? and s.deleted_at is null)
      group by l.language`,
    [channelId],
  );
}

export function createBlogSitemapSource(deps: BlogSitemapSourceDeps): BlogSitemapSource {
  return {
    ...createSitemapChangeRelay(),
    type: 'blog',
    contributorModuleId: 'blog',

    async list(channel, range, limit) {
      const settings = await deps.settings.getResolved(channel.id);
      if (!settings.enabled || limit <= 0) return { entities: [], next: null };
      const em = deps.emFactory();

      const raw: Raw[] = [];
      const take = async (kind: BlogUrlKeyEntityKind) => {
        const bounds = idBounds(KIND[kind].prefix, range);
        if (bounds === null || raw.length >= limit) return;
        const rows = await em.execute<EntityRow[]>(KIND[kind].sql, [
          channel.id,
          bounds.after,
          bounds.after,
          bounds.before,
          bounds.before,
          limit - raw.length,
        ]);
        for (const row of rows) raw.push({ key: `${KIND[kind].prefix}${row.id}`, kind, row });
      };
      await take('category');
      if (raw.length < limit && inRange(INDEX_KEY, range)) raw.push({ key: INDEX_KEY, kind: 'index' });
      await take('post');
      const next = raw.length < limit ? null : raw[raw.length - 1]!.key;

      const entities = await toEntities(em, channel, settings, raw);
      return { entities, next };
    },
  };
}

async function toEntities(
  em: EntityManager,
  channel: SitemapSourceChannel,
  settings: ResolvedBlogSettings,
  raw: readonly Raw[],
): Promise<SitemapEntity[]> {
  const facts = sitemapChannelUrlFacts(channel);
  const languages = channel.languages.map((language) => language.languageCode);
  const prefix = (languageCode: string) => prefixFor(settings, languageCode);
  const entry = (view: BlogPathView, languageCode: string, lastModified: Date | null): SitemapEntry => ({
    languageCode,
    path: blogPath({ ...view, languageCode, channel: facts, prefix: prefix(languageCode) }),
    logicalPath: blogDefaultPath({ ...view, prefix: prefix(languageCode) }),
    lastModified,
  });
  const xDefaultOf = (entries: readonly SitemapEntry[]) => entries.find((e) => e.languageCode === channel.defaultLanguage)?.logicalPath ?? null;

  // The effective key of every listed entity in every channel language: its key row, else its slug.
  const keysByLanguage = new Map<string, Map<string, string>>();
  for (const kind of ['category', 'post'] as const) {
    const rows = raw.flatMap((r) => (r.kind === kind ? [r.row] : []));
    if (rows.length === 0) continue;
    for (const languageCode of languages) {
      for (const [entityId, key] of await effectiveKeys(em, kind, rows, languageCode)) {
        const byLanguage = keysByLanguage.get(entityId) ?? new Map<string, string>();
        byLanguage.set(languageCode, key);
        keysByLanguage.set(entityId, byLanguage);
      }
    }
  }

  const newest = raw.some((r) => r.kind === 'index') ? await newestPostPerLanguage(em, channel.id) : [];

  return raw.flatMap((r): SitemapEntity[] => {
    if (r.kind === 'index') {
      const entries = languages.map((languageCode) =>
        entry({ view: 'index' }, languageCode, latestModified(...newest.filter((n) => sameLanguage(n.language, languageCode)).map((n) => n.at))),
      );
      return [{ key: r.key, entityId: INDEX_KEY, entries, xDefaultPath: xDefaultOf(entries) }];
    }
    const assigned = r.row.languages ?? [];
    const isIn = (languageCode: string) =>
      (r.kind === 'category' && assigned.length === 0) || assigned.some((code) => sameLanguage(code, languageCode));
    const lastModified = r.kind === 'post' ? latestModified(r.row.updated_at, r.row.published_at) : latestModified(r.row.updated_at);
    const entries = languages
      .filter(isIn)
      .map((languageCode) =>
        entry({ view: 'entry', key: keysByLanguage.get(r.row.id)?.get(languageCode) ?? r.row.slug }, languageCode, lastModified),
      );
    if (entries.length === 0) return [];
    return [{ key: r.key, entityId: r.row.id, entries, xDefaultPath: xDefaultOf(entries) }];
  });
}
