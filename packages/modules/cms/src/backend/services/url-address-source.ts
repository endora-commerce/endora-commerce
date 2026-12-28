import type { EntityManager } from '@mikro-orm/postgresql';
import {
  addressClassKey,
  CMS_CONTENT_CHANGED_EVENT,
  cmsLocalizedPage,
  permissionsNotHeld,
  type AddressClass,
  type AdminViewerContext,
  type CmsPageTranslations,
  type CompiledEntityAddresses,
  type PermissionReadPort,
  type TrackedAddress,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { channelPaths, loadChannelPageNodes, type ChannelPageNode } from './page-paths.js';

/**
 * `specs/213-url-redirects/` T042 — the `cms_page` address source for `url_redirects`
 * (`contracts/events-and-ports.md` §3, research R-19), over `page-paths.ts`: a page's public path
 * on a channel in each language it is served in — published, active, declared and carrying content,
 * a language of the channel. CMS pages have no audience, so every address is `public`.
 *
 * It tracks moves (T085, T091; research R-8): `addressesOf` answers named pages' current addresses on
 * every channel they are bound to, and with `includeDependents` every descendant whose public path
 * includes a named page — the pages whose address a parent's slug, a language's slug or the
 * parent-path option moves; `listAddresses` pages a channel's served pages by id.
 *
 * Which pages a `cms.content_changed.v1` may have moved is answered here, from this module's own
 * payload (`changedIds`, T089a): none for a block, template, hook or assets change; the `pageIds` a
 * page change names; every page for a page change without them, or a payload it cannot read.
 *
 * An administrator sees a page here as on the CMS page list (T159): with `cms.read`.
 * `visibleToAdmin`, `resolveKeys` and `labels` apply that rule; `labels` answers the page's name in
 * the language asked for, else its own name (`cmsLocalizedPage`).
 */

/** The permission the CMS page list needs, and with it a page's name or slug here (T159). */
export const CMS_PAGE_ADMIN_READ_PERMISSION = 'cms.read';

export interface CmsPageAddressSourceDeps {
  readonly emFactory: () => EntityManager;
  readonly channels: Pick<SalesChannelResolutionPort, 'getById'>;
  /** `admin_roles`' `permissionService`, resolved per call. */
  readonly permissions: Pick<PermissionReadPort, 'listPermissions'>;
}

/**
 * Per page id: the languages it is served in on the channel (published, active, with content). With
 * `page`, only the first `limit` served pages whose id sorts after `after`, in id order.
 */
async function servedLanguages(
  em: EntityManager,
  channelId: string,
  ids: readonly string[] | null,
  page?: { readonly after: string | null; readonly limit: number },
): Promise<Map<string, string[]>> {
  const params: unknown[] = [channelId];
  let filter = '';
  if (ids !== null) {
    filter += ' and p.id::text = any(array[?]::text[])';
    params.push([...ids]);
  }
  if (page?.after != null) {
    filter += ' and p.id::text collate "C" > ?';
    params.push(page.after);
  }
  const order = page === undefined ? '' : ' order by p.id::text collate "C" limit ?';
  if (page !== undefined) params.push(page.limit);
  const rows = await em.execute<Array<{ id: string; languages: string[] | null }>>(
    `select p.id::text as id,
            coalesce((select jsonb_agg(l.value) from jsonb_array_elements_text(p.languages) as l(value)
                       where jsonb_exists(coalesce(p.content -> 'languages', '{}'::jsonb), l.value)), '[]'::jsonb) as languages
       from cms_pages p
       join cms_page_sales_channels c on c.page_id = p.id and c.sales_channel_id = ?
      where p.status = 'published' and p.active = true${filter}${order}`,
    params,
  );
  return new Map(rows.map((row) => [row.id, row.languages ?? []]));
}

/**
 * The named pages and, with `includeDependents`, every page of the channel whose public path includes
 * one of them: a child that includes its parent's path, through every level that does (R19D).
 */
function withDependents(nodes: readonly ChannelPageNode[], channelId: string, named: ReadonlySet<string>, includeDependents: boolean): Set<string> {
  const out = new Set<string>();
  const onChannel = nodes.filter((node) => node.salesChannelId === channelId);
  for (const node of onChannel) if (named.has(node.id)) out.add(node.id);
  if (!includeDependents) return out;
  const children = new Map<string, ChannelPageNode[]>();
  for (const node of onChannel) {
    if (node.parentPageId === null || !node.parentPathInUrl) continue;
    children.set(node.parentPageId, [...(children.get(node.parentPageId) ?? []), node]);
  }
  const queue = [...out];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    for (const child of children.get(id) ?? []) {
      if (out.has(child.id)) continue;
      out.add(child.id);
      queue.push(child.id);
    }
  }
  return out;
}

/** The change kinds that cannot move a page's address: nothing a page's path is made of. */
const KINDS_THAT_MOVE_NO_PAGE: ReadonlySet<string> = new Set(['block', 'template', 'hook', 'assets']);

/** The pages a CMS change event may have moved (T089a); `'*'` where the payload does not say. */
export function changedPageIds(event: string, payload: unknown): readonly string[] | '*' {
  if (event !== CMS_CONTENT_CHANGED_EVENT || typeof payload !== 'object' || payload === null) return '*';
  const change = payload as { readonly kind?: unknown; readonly pageIds?: unknown };
  if (typeof change.kind === 'string' && KINDS_THAT_MOVE_NO_PAGE.has(change.kind)) return [];
  if (change.kind !== 'page' || !Array.isArray(change.pageIds)) return '*';
  return change.pageIds.every((id): id is string => typeof id === 'string') ? change.pageIds : '*';
}

/** Page id → language → path, flattened into tracked addresses in the map's order, each page's languages sorted. */
function tracked(channelId: string, addresses: ReadonlyMap<string, ReadonlyMap<string, string>>): TrackedAddress[] {
  const out: TrackedAddress[] = [];
  for (const id of addresses.keys()) {
    const paths = addresses.get(id) as ReadonlyMap<string, string>;
    for (const language of [...paths.keys()].sort()) {
      out.push({ entityType: 'cms_page', entityId: id, salesChannelId: channelId, languageCode: language, logicalPath: paths.get(language) as string });
    }
  }
  return out;
}

/**
 * Page id → language → logical path on the channel, for the pages of `ids` (every page when `null`;
 * the next page of them in id order with `page`): published, active pages bound to the channel, in
 * each channel language they are served in. `nodes`, when the caller has read the channel's tree.
 */
async function channelPageAddresses(
  em: EntityManager,
  channel: { readonly id: string; readonly languages: readonly string[] },
  ids: readonly string[] | null,
  options: { readonly page?: { readonly after: string | null; readonly limit: number }; readonly nodes?: readonly ChannelPageNode[] } = {},
): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  if (ids !== null && ids.length === 0) return out;
  const served = await servedLanguages(em, channel.id, ids, options.page);
  if (served.size === 0) return out;
  const nodes = options.nodes ?? (await loadChannelPageNodes(em, [channel.id]));
  for (const language of channel.languages) {
    let paths: Map<string, string> | null = null;
    for (const [id, languages] of served) {
      if (!languages.some((code) => code.toLowerCase() === language.toLowerCase())) continue;
      paths ??= channelPaths(nodes, channel.id, language);
      const path = paths.get(id);
      if (path === undefined) continue;
      const own = out.get(id) ?? new Map<string, string>();
      own.set(language, `/${path}`);
      out.set(id, own);
    }
  }
  return out;
}

/**
 * The one page lookup behind `classifyPaths` here and feature 220's `entitiesAtPaths` of the `cms`
 * sitemap source (`specs/220-page-robots-canonical/contracts/sitemap-indexability.md` §1): which page
 * holds each (language, logical path) on the channel as its current address, compared without case.
 * Keyed by {@link addressClassKey} over the item as given; an item no page holds is absent. Pages keep
 * no former key (`url_redirects` tracks their moves), so every answer is `live`. Applies no audience.
 * Two statements whatever the number of items, none for no item.
 */
export async function cmsPagesAtPaths(
  em: EntityManager,
  channel: { readonly id: string; readonly languages: readonly string[] },
  items: readonly { readonly languageCode: string; readonly logicalPath: string }[],
): Promise<Map<string, { readonly entityId: string; readonly class: AddressClass }>> {
  const out = new Map<string, { readonly entityId: string; readonly class: AddressClass }>();
  if (items.length === 0) return out;
  const live = new Map<string, string>();
  for (const [id, paths] of await channelPageAddresses(em, channel, null)) {
    for (const [language, path] of paths) {
      const probe = addressClassKey(language.toLowerCase(), path.toLowerCase());
      if (!live.has(probe)) live.set(probe, id);
    }
  }
  for (const item of items) {
    const holder = live.get(addressClassKey(item.languageCode.toLowerCase(), item.logicalPath.toLowerCase()));
    if (holder !== undefined) out.set(addressClassKey(item.languageCode, item.logicalPath), { entityId: holder, class: 'live' });
  }
  return out;
}

export function createCmsPageAddressSource(deps: CmsPageAddressSourceDeps): UrlAddressSource {
  /**
   * Page id → language → logical path, for the pages of `ids` (every page when `null`; the next
   * page of them in id order with `page`). `nodes`, when the caller has read the channel's tree.
   */
  const addresses = async (
    channelId: string,
    ids: readonly string[] | null,
    options: { readonly page?: { readonly after: string | null; readonly limit: number }; readonly nodes?: readonly ChannelPageNode[] } = {},
  ): Promise<Map<string, Map<string, string>>> => {
    const channel = await deps.channels.getById(channelId);
    if (channel === null || channel === undefined) return new Map();
    const languages = channel.languages.length > 0 ? channel.languages : [channel.defaultLanguage];
    return channelPageAddresses(deps.emFactory(), { id: channelId, languages }, ids, options);
  };

  /** Whether the administrator may read CMS pages; the system caller may. */
  const mayRead = async (viewer: AdminViewerContext): Promise<boolean> =>
    viewer.adminUserId === null ||
    permissionsNotHeld([CMS_PAGE_ADMIN_READ_PERMISSION], await deps.permissions.listPermissions(viewer.adminUserId)).length === 0;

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
    changedIds: changedPageIds,
    tracksMoves: true,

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
      const channel = await deps.channels.getById(channelId);
      if (channel === null || channel === undefined) return out;
      const languages = channel.languages.length > 0 ? channel.languages : [channel.defaultLanguage];
      for (const [key, held] of await cmsPagesAtPaths(deps.emFactory(), { id: channelId, languages }, items)) out.set(key, held.class);
      return out;
    },

    async resolveKeys(keys, viewer) {
      const out = new Map<string, string>();
      if (keys.length === 0 || !(await mayRead(viewer))) return out;
      const rows = await deps
        .emFactory()
        .execute<Array<{ id: string; slug: string }>>(
          `select id::text as id, slug from cms_pages where slug = any(array[?]::text[]) order by created_at asc`,
          [[...new Set(keys)]],
        );
      for (const row of rows) if (!out.has(row.slug)) out.set(row.slug, row.id);
      return out;
    },

    // The CMS page list's rule: every page, for an administrator with `cms.read`.
    visibleToAdmin: async (ids, viewer) => ((await mayRead(viewer)) ? existing(ids) : new Set()),

    async labels(ids, viewer, languageCode) {
      const out = new Map<string, string>();
      if (ids.length === 0 || !(await mayRead(viewer))) return out;
      const rows = await deps.emFactory().execute<
        Array<{ id: string; name: string; slug: string; languages: string[] | null; translations: CmsPageTranslations | null }>
      >(`select id::text as id, name, slug, languages, translations from cms_pages where id::text = any(array[?]::text[])`, [[...new Set(ids)]]);
      for (const row of rows) {
        const languages = row.languages ?? [];
        // The page's own spelling of the language asked for, if it carries it.
        const language = languages.find((code) => code.toLowerCase() === languageCode.toLowerCase()) ?? languageCode;
        const name = cmsLocalizedPage({ name: row.name, slug: row.slug, languages, translations: row.translations }, language).name;
        out.set(row.id, name.trim() === '' ? row.slug : name);
      }
      return out;
    },

    async missing(ids) {
      const found = await existing(ids);
      return new Set(ids.filter((id) => !found.has(id)));
    },

    formerAddresses: async () => ({ items: [], next: null }),

    async addressesOf(ids, options) {
      if (ids.length === 0) return [];
      const em = deps.emFactory();
      const named = new Set(ids);
      const bound = await em.execute<Array<{ channel_id: string }>>(
        `select distinct sales_channel_id::text as channel_id from cms_page_sales_channels where page_id::text = any(array[?]::text[]) order by 1`,
        [[...named]],
      );
      const out: TrackedAddress[] = [];
      for (const { channel_id: channelId } of bound) {
        const nodes = await loadChannelPageNodes(em, [channelId]);
        const wanted = withDependents(nodes, channelId, named, options.includeDependents);
        if (wanted.size === 0) continue;
        out.push(...tracked(channelId, await addresses(channelId, [...wanted], { nodes })));
      }
      return out;
    },

    async listAddresses(channelId, cursor, limit) {
      // Whole pages, in id order: a page's languages never split across two answers. At least one
      // page per answer, so a page served in more languages than `limit` still moves the cursor on.
      const channel = await deps.channels.getById(channelId);
      if (channel === null || channel === undefined) return { items: [], next: null };
      const em = deps.emFactory();
      const nodes = await loadChannelPageNodes(em, [channelId]);
      const batch = Math.max(1, limit) + 1;
      const items: TrackedAddress[] = [];
      let after = cursor;
      for (;;) {
        const served = await servedLanguages(em, channelId, null, { after, limit: batch });
        if (served.size === 0) return { items, next: null };
        const paths = await addresses(channelId, [...served.keys()], { nodes });
        for (const id of served.keys()) {
          const own = paths.has(id) ? tracked(channelId, new Map([[id, paths.get(id) as Map<string, string>]])) : [];
          if (items.length > 0 && items.length + own.length > limit) return { items, next: after };
          items.push(...own);
          after = id;
        }
        if (served.size < batch) return { items, next: null };
      }
    },
  };
}
