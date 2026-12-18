import type { EntityManager } from '@mikro-orm/postgresql';
import {
  addressClassKey,
  CMS_CONTENT_CHANGED_EVENT,
  type AddressClass,
  type CompiledEntityAddresses,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { channelPaths, loadChannelPageNodes } from './page-paths.js';

/**
 * `specs/213-url-redirects/` T042 — the `cms_page` address source for `url_redirects`
 * (`contracts/events-and-ports.md` §3, research R-19), over `page-paths.ts`: a page's public path
 * on a channel in each language it is served in — published, active, declared and carrying content,
 * a language of the channel. CMS pages have no audience, so every address is `public`.
 *
 * `tracksMoves` stays `false` until the automatic redirects land (tasks T090), which add
 * `addressesOf` and `listAddresses`.
 */

export interface CmsPageAddressSourceDeps {
  readonly emFactory: () => EntityManager;
  readonly channels: Pick<SalesChannelResolutionPort, 'getById'>;
}

/** Per page id: the languages it is served in on the channel (published, active, with content). */
async function servedLanguages(em: EntityManager, channelId: string, ids: readonly string[] | null): Promise<Map<string, string[]>> {
  const rows = await em.execute<Array<{ id: string; languages: string[] | null }>>(
    `select p.id::text as id,
            coalesce((select jsonb_agg(l.value) from jsonb_array_elements_text(p.languages) as l(value)
                       where jsonb_exists(coalesce(p.content -> 'languages', '{}'::jsonb), l.value)), '[]'::jsonb) as languages
       from cms_pages p
       join cms_page_sales_channels c on c.page_id = p.id and c.sales_channel_id = ?
      where p.status = 'published' and p.active = true ${ids === null ? '' : 'and p.id::text = any(array[?]::text[])'}`,
    ids === null ? [channelId] : [channelId, [...ids]],
  );
  return new Map(rows.map((row) => [row.id, row.languages ?? []]));
}

export function createCmsPageAddressSource(deps: CmsPageAddressSourceDeps): UrlAddressSource {
  /** Page id → language → logical path, for the pages of `ids` (every page when `null`). */
  const addresses = async (channelId: string, ids: readonly string[] | null): Promise<Map<string, Map<string, string>>> => {
    const out = new Map<string, Map<string, string>>();
    const channel = await deps.channels.getById(channelId);
    if (channel === null || channel === undefined || (ids !== null && ids.length === 0)) return out;
    const em = deps.emFactory();
    const served = await servedLanguages(em, channelId, ids);
    if (served.size === 0) return out;
    const nodes = await loadChannelPageNodes(em, [channelId]);
    const channelLanguages = channel.languages.length > 0 ? channel.languages : [channel.defaultLanguage];
    for (const language of channelLanguages) {
      let paths: Map<string, string> | null = null;
      for (const [id, languages] of served) {
        if (!languages.some((code) => code.toLowerCase() === language.toLowerCase())) continue;
        paths ??= channelPaths(nodes, channelId, language);
        const path = paths.get(id);
        if (path === undefined) continue;
        const own = out.get(id) ?? new Map<string, string>();
        own.set(language, `/${path}`);
        out.set(id, own);
      }
    }
    return out;
  };

  const existing = async (ids: readonly string[]): Promise<Set<string>> => {
    if (ids.length === 0) return new Set();
    const rows = await deps
      .emFactory()
      .execute<Array<{ id: string }>>(`select id::text as id from cms_pages where id::text = any(array[?]::text[])`, [[...new Set(ids)]]);
    return new Set(rows.map((row) => row.id));
  };

  return {
    entityType: 'cms_page',
    changeEvents: [CMS_CONTENT_CHANGED_EVENT],
    tracksMoves: false,

    async compileAddresses(channelId, ids) {
      const out = new Map<string, CompiledEntityAddresses>();
      for (const [id, paths] of await addresses(channelId, ids)) out.set(id, { visibility: 'public', paths });
      return out;
    },

    async visibleAddress(request, id, languageCode) {
      const paths = (await addresses(request.salesChannelId, [id])).get(id);
      if (paths === undefined) return null;
      for (const [language, path] of paths) if (language.toLowerCase() === languageCode.toLowerCase()) return path;
      return null;
    },

    async classifyPaths(channelId, items) {
      const out = new Map<string, AddressClass>();
      if (items.length === 0) return out;
      const live = new Set<string>();
      for (const paths of (await addresses(channelId, null)).values()) {
        for (const [language, path] of paths) live.add(addressClassKey(language.toLowerCase(), path.toLowerCase()));
      }
      for (const item of items) {
        if (live.has(addressClassKey(item.languageCode.toLowerCase(), item.logicalPath.toLowerCase()))) {
          out.set(addressClassKey(item.languageCode, item.logicalPath), 'live');
        }
      }
      return out;
    },

    async resolveKeys(keys) {
      const out = new Map<string, string>();
      if (keys.length === 0) return out;
      const rows = await deps
        .emFactory()
        .execute<Array<{ id: string; slug: string }>>(
          `select id::text as id, slug from cms_pages where slug = any(array[?]::text[]) order by created_at asc`,
          [[...new Set(keys)]],
        );
      for (const row of rows) if (!out.has(row.slug)) out.set(row.slug, row.id);
      return out;
    },

    // Every administrator who may manage URL redirects may see every CMS page's address.
    visibleToAdmin: (ids) => existing(ids),

    async missing(ids) {
      const found = await existing(ids);
      return new Set(ids.filter((id) => !found.has(id)));
    },

    formerAddresses: async () => ({ items: [], next: null }),
  };
}
