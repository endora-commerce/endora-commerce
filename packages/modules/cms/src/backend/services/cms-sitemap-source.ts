import type { EntityManager } from '@mikro-orm/postgresql';
import {
  createSitemapChangeRelay,
  latestModified,
  sameLanguage,
  sitemapChannelUrlFacts,
  storefrontPagePath,
  type SitemapChange,
  type SitemapEntity,
  type SitemapSource,
} from '@endora-commerce/contracts';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { channelPaths, loadChannelPageNodes } from './page-paths.js';
import { cmsPagesAtPaths } from './url-address-source.js';

/**
 * The `cms` sitemap source (`specs/217-sitemap-index/contracts/sitemap-sources.md` §2): the pages the
 * storefront serves on the channel — published, active, bound to it in `cms_page_sales_channels`,
 * which is what the page resolver itself reads — in each language they have content in, at their full
 * public path there. The page chosen as the home page is left out: its one address is `/`, which the
 * storefront lists itself.
 */

export interface CmsSitemapSource extends SitemapSource {
  /** Report a change of these pages; reaches nobody while `seo` is not composed. */
  notify(change: SitemapChange): void;
}

export interface CmsSitemapSourceDeps {
  readonly emFactory: () => EntityManager;
  readonly settings: Pick<SettingsReadPort, 'getMany'>;
  /** The setting holding the slug of the page chosen as a channel's home page. */
  readonly homePageSetting: string;
  readonly now?: () => Date;
}

/** A slug as the storefront compares it: no empty segments, lower case. */
function normalizedSlug(slug: string): string {
  return slug
    .split('/')
    .filter((segment) => segment !== '')
    .map((segment) => segment.toLowerCase())
    .join('/');
}

/** `''` where no page is chosen, or the setting cannot be read. */
async function homePageSlug({ settings, homePageSetting }: CmsSitemapSourceDeps, salesChannelId: string): Promise<string> {
  const stored = (await settings.getMany([homePageSetting], salesChannelId)).get(homePageSetting);
  return stored?.ok === true && typeof stored.value === 'string' ? stored.value : '';
}

interface PageRow {
  id: string;
  slug: string;
  updated_at: Date | string;
  published_at: Date | string | null;
  languages: string[] | null;
}

export function createCmsSitemapSource(deps: CmsSitemapSourceDeps): CmsSitemapSource {
  const now = deps.now ?? (() => new Date());
  return {
    ...createSitemapChangeRelay(),
    type: 'cms',
    seoEntityType: 'cms_page',
    contributorModuleId: 'cms',

    // Feature 220 (ruling OQ-1): the lookup `classifyPaths` of the `cms_page` address source runs.
    entitiesAtPaths: (channel, items) =>
      cmsPagesAtPaths(deps.emFactory(), { id: channel.id, languages: channel.languages.map((language) => language.languageCode) }, items),

    async list(channel, range, limit) {
      const em = deps.emFactory();
      const rows = await em.execute<PageRow[]>(
        `select p.id::text as id, c.slug, p.updated_at, p.published_at,
                (select jsonb_agg(l.value) from jsonb_array_elements_text(p.languages) as l(value)
                  where jsonb_exists(coalesce(p.content -> 'languages', '{}'::jsonb), l.value)) as languages
           from cms_pages p
           join cms_page_sales_channels c on c.page_id = p.id and c.sales_channel_id = ?
          where p.status = 'published' and p.active = true
            and (?::uuid is null or p.id > ?::uuid) and (?::uuid is null or p.id < ?::uuid)
          order by p.id asc limit ?`,
        [channel.id, range.after, range.after, range.before, range.before, limit],
      );
      const next = rows.length < limit ? null : rows[rows.length - 1]!.id;
      if (rows.length === 0) return { entities: [], next };

      const home = normalizedSlug(await homePageSlug(deps, channel.id));
      const nodes = await loadChannelPageNodes(em, [channel.id]);
      const paths = new Map(channel.languages.map(({ languageCode }) => [languageCode, channelPaths(nodes, channel.id, languageCode)]));
      const facts = sitemapChannelUrlFacts(channel);
      const at = now().getTime();
      const entities = rows.flatMap((row): SitemapEntity[] => {
        if (home !== '' && normalizedSlug(row.slug) === home) return [];
        // A page has one time for every language; a publication still to come is not a change yet.
        const published = row.published_at !== null && new Date(row.published_at).getTime() <= at ? row.published_at : null;
        const lastModified = latestModified(row.updated_at, published);
        const entries = channel.languages.flatMap(({ languageCode }) => {
          const path = paths.get(languageCode)?.get(row.id);
          if (path === undefined || !(row.languages ?? []).some((code) => sameLanguage(code, languageCode))) return [];
          const logicalPath = `/${path}`;
          return [{ languageCode, path: storefrontPagePath({ path: logicalPath, languageCode, channel: facts }), logicalPath, lastModified }];
        });
        if (entries.length === 0) return [];
        return [
          {
            key: row.id,
            entityId: row.id,
            entries,
            xDefaultPath: entries.find((entry) => entry.languageCode === channel.defaultLanguage)?.logicalPath ?? null,
          },
        ];
      });
      return { entities, next };
    },
  };
}
