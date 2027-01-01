import type { EntityManager } from '@mikro-orm/postgresql';
import {
  BLOG_CONTENT_CHANGED_EVENT,
  addressClassKey,
  blogDefaultPath,
  permissionsNotHeld,
  type AdminViewerContext,
  type CompiledEntityAddresses,
  type FormerAddress,
  type PermissionReadPort,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import { effectiveState, type SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { BlogUrlKeyEntityKind } from '@endora-commerce/contracts';
import type { BlogSettingsResolver } from './blog-settings-resolver.js';
import { prefixFor } from './blog-storefront-resolver.js';

/**
 * `specs/213-url-redirects/` T043 — the `blog_post` and `blog_category` address sources for
 * `url_redirects` (`contracts/events-and-ports.md` §3, research R-19): an entity's path under the
 * channel's blog prefix with its effective key per language (its key row, else its slug), where it
 * is served — published and active (a post) or enabled (a category), on the channel and in the
 * language, with the blog switched on for the channel. Blog entities have no audience, so every
 * address is `public`. Blog keeps its own former keys (`blog_url_redirects`), so `tracksMoves` is
 * `false`.
 *
 * `blog.content_changed.v1` asks for a compile of every channel after a blog write, as
 * `cms.content_changed.v1` does; with no move to track the source reads no ids from its payload.
 *
 * An administrator sees a post or a category here as on the blog's own lists (T159): with
 * `blog.read`. `visibleToAdmin`, `resolveKeys` and `labels` apply that rule; `labels` answers the
 * entity's name in the language asked for, else a name it has, else its slug.
 */

/** The permission the blog's post and category lists need, and with it a name or slug here (T159). */
export const BLOG_ADMIN_READ_PERMISSION = 'blog.read';

/** A name map's entry for `languageCode` (any case), else its first non-blank entry; `null` when it has none. */
function pickBlogName(names: Readonly<Record<string, string>> | null | undefined, languageCode: string): string | null {
  if (names == null) return null;
  const wanted = languageCode.toLowerCase();
  for (const [code, value] of Object.entries(names)) {
    if (code.toLowerCase() === wanted && typeof value === 'string' && value.trim() !== '') return value;
  }
  for (const value of Object.values(names)) if (typeof value === 'string' && value.trim() !== '') return value;
  return null;
}

export interface BlogAddressSourceDeps {
  readonly emFactory: () => EntityManager;
  readonly channels: Pick<SalesChannelResolutionPort, 'getById'>;
  readonly settings: Pick<BlogSettingsResolver, 'getResolved'>;
  /** `admin_roles`' `permissionService`, resolved per call. */
  readonly permissions: Pick<PermissionReadPort, 'listPermissions'>;
  /** Whether `seo` is present: only then does the blog redirect its former keys. Default: the effective state. */
  readonly seoPresent?: () => boolean;
}

const KIND = {
  post: {
    entityType: 'blog_post',
    table: 'blog_posts',
    channels: 'blog_post_sales_channels',
    channelFk: 'blog_post_id',
    served: `e.active = true and e.status = 'published'`,
    inLanguage: `exists (select 1 from blog_post_languages l where l.blog_post_id = e.id and lower(l.language) = lower(x.language))`,
  },
  category: {
    entityType: 'blog_category',
    table: 'blog_categories',
    channels: 'blog_category_sales_channels',
    channelFk: 'blog_category_id',
    served: `e.enabled = true`,
    // A category assigned no language at all — the seeded `Default` — is in every one.
    inLanguage: `(not exists (select 1 from blog_category_languages l0 where l0.blog_category_id = e.id)
                  or exists (select 1 from blog_category_languages l where l.blog_category_id = e.id and lower(l.language) = lower(x.language)))`,
  },
} as const;

/** The single path segment after the blog prefix: `/<prefix>/<key>` ⇒ `key`. */
function keyAfterPrefix(path: string, prefix: string): string | null {
  const head = `/${prefix}/`;
  if (!path.toLowerCase().startsWith(head.toLowerCase())) return null;
  const rest = path.slice(head.length);
  if (rest === '' || rest.includes('/')) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return null;
  }
}

function createBlogAddressSource(kind: BlogUrlKeyEntityKind, deps: BlogAddressSourceDeps): UrlAddressSource {
  const k = KIND[kind];

  /** Served entities of the kind on the channel, with their effective key per channel language. */
  const served = async (
    channelId: string,
    ids: readonly string[] | null,
  ): Promise<{ prefixes: Map<string, string>; rows: Array<{ id: string; language: string; key: string }> } | null> => {
    const channel = await deps.channels.getById(channelId);
    if (channel === null || channel === undefined) return null;
    const settings = await deps.settings.getResolved(channelId);
    if (!settings.enabled) return null;
    const languages = channel.languages.length > 0 ? [...channel.languages] : [channel.defaultLanguage];
    const prefixes = new Map(languages.map((language) => [language, prefixFor(settings, language)]));
    if (ids !== null && ids.length === 0) return { prefixes, rows: [] };
    const params: unknown[] = [languages, channelId];
    let filter = '';
    if (ids !== null) {
      filter = 'and e.id::text = any(array[?]::text[])';
      params.push([...ids]);
    }
    const rows = await deps.emFactory().execute<Array<{ id: string; language: string; key: string }>>(
      `select e.id::text as id, x.language,
              coalesce((select u.key from blog_url_keys u
                         where u.entity_kind = '${kind}' and u.entity_id = e.id and lower(u.language_code) = lower(x.language)
                         limit 1), e.slug) as key
         from ${k.table} e
         cross join unnest(array[?]::text[]) as x(language)
        where e.deleted_at is null and ${k.served}
          and exists (select 1 from ${k.channels} s where s.${k.channelFk} = e.id and s.sales_channel_id = ? and s.deleted_at is null)
          and ${k.inLanguage} ${filter}`,
      params,
    );
    return { prefixes, rows };
  };

  /** Whether the administrator may read the blog; the system caller may. */
  const mayRead = async (viewer: AdminViewerContext): Promise<boolean> =>
    viewer.adminUserId === null ||
    permissionsNotHeld([BLOG_ADMIN_READ_PERMISSION], await deps.permissions.listPermissions(viewer.adminUserId)).length === 0;

  const existing = async (ids: readonly string[]): Promise<Set<string>> => {
    if (ids.length === 0) return new Set();
    const rows = await deps
      .emFactory()
      .execute<Array<{ id: string }>>(`select id::text as id from ${k.table} where deleted_at is null and id::text = any(array[?]::text[])`, [
        [...new Set(ids)],
      ]);
    return new Set(rows.map((row) => row.id));
  };

  /** Per item an entity of the kind holds: as its live key, or as a former key of the entity named. */
  const heldAt = async (
    channelId: string,
    items: readonly { readonly languageCode: string; readonly logicalPath: string }[],
  ): Promise<Map<string, { class: 'live' } | { class: 'former'; entityId: string }>> => {
    const out = new Map<string, { class: 'live' } | { class: 'former'; entityId: string }>();
    if (items.length === 0) return out;
    const found = await served(channelId, null);
    if (found === null) return out;
    const live = new Set(found.rows.map((row) => addressClassKey(row.language.toLowerCase(), row.key.toLowerCase())));
    const servedIds = [...new Set(found.rows.map((row) => row.id))];
    const former = new Map<string, string>();
    if (servedIds.length > 0) {
      const rows = await deps
        .emFactory()
        .execute<Array<{ entity_id: string; language_code: string; key: string }>>(
          `select entity_id::text as entity_id, language_code, key from blog_url_redirects where entity_kind = ? and entity_id::text = any(array[?]::text[])`,
          [kind, servedIds],
        );
      for (const row of rows) former.set(addressClassKey(row.language_code.toLowerCase(), row.key.toLowerCase()), row.entity_id);
    }
    for (const item of items) {
      const language = [...found.prefixes.keys()].find((code) => code.toLowerCase() === item.languageCode.toLowerCase());
      if (language === undefined) continue;
      const key = keyAfterPrefix(item.logicalPath, found.prefixes.get(language) ?? '');
      if (key === null) continue;
      const probe = addressClassKey(language.toLowerCase(), key.toLowerCase());
      const at = addressClassKey(item.languageCode, item.logicalPath);
      const entityId = former.get(probe);
      if (live.has(probe)) out.set(at, { class: 'live' });
      else if (entityId !== undefined) out.set(at, { class: 'former', entityId });
    }
    return out;
  };

  const pathOf = (prefix: string, key: string) => blogDefaultPath({ view: 'entry', key, prefix });

  return {
    entityType: k.entityType,
    changeEvents: [BLOG_CONTENT_CHANGED_EVENT],
    tracksMoves: false,

    async compileAddresses(channelId, ids) {
      const out = new Map<string, CompiledEntityAddresses>();
      const found = await served(channelId, ids);
      if (found === null) return out;
      for (const row of found.rows) {
        const paths = (out.get(row.id)?.paths as Map<string, string> | undefined) ?? new Map<string, string>();
        paths.set(row.language, pathOf(found.prefixes.get(row.language) ?? '', row.key));
        out.set(row.id, { visibility: 'public', paths });
      }
      return out;
    },

    async visibleAddress(request, id, languageCode) {
      const found = await served(request.salesChannelId, [id]);
      const row = found?.rows.find((r) => r.language.toLowerCase() === languageCode.toLowerCase());
      return found === null || row === undefined ? null : pathOf(found.prefixes.get(row.language) ?? '', row.key);
    },

    classifyPaths: async (channelId, items) => new Map([...(await heldAt(channelId, items))].map(([key, held]) => [key, held.class])),

    redirectsFormerKeys: deps.seoPresent ?? (() => effectiveState.isPresent('seo')),

    async formerKeyTargets(channelId, items) {
      const out = new Map<string, string>();
      for (const [key, held] of await heldAt(channelId, items)) if (held.class === 'former') out.set(key, held.entityId);
      return out;
    },

    async resolveKeys(keys, viewer) {
      const out = new Map<string, string>();
      if (keys.length === 0 || !(await mayRead(viewer))) return out;
      const rows = await deps
        .emFactory()
        .execute<Array<{ id: string; slug: string }>>(
          `select id::text as id, slug from ${k.table} where deleted_at is null and slug = any(array[?]::text[])`,
          [[...new Set(keys)]],
        );
      for (const row of rows) out.set(row.slug, row.id);
      return out;
    },

    // The blog lists' rule: every entity not deleted, for an administrator with `blog.read`.
    visibleToAdmin: async (ids, viewer) => ((await mayRead(viewer)) ? existing(ids) : new Set()),

    async labels(ids, viewer, languageCode) {
      const out = new Map<string, string>();
      if (ids.length === 0 || !(await mayRead(viewer))) return out;
      const rows = await deps
        .emFactory()
        .execute<Array<{ id: string; slug: string; name: Record<string, string> | null }>>(
          `select id::text as id, slug, name from ${k.table} where deleted_at is null and id::text = any(array[?]::text[])`,
          [[...new Set(ids)]],
        );
      for (const row of rows) out.set(row.id, pickBlogName(row.name, languageCode) ?? row.slug);
      return out;
    },

    async missing(ids) {
      const found = await existing(ids);
      return new Set(ids.filter((id) => !found.has(id)));
    },

    async formerAddresses(channelId, cursor, limit) {
      const offset = cursor === null ? 0 : Number.parseInt(cursor, 10) || 0;
      const params: unknown[] = [kind];
      let channelFilter = '';
      if (channelId !== null) {
        channelFilter = 'and s.sales_channel_id = ?';
        params.push(channelId);
      }
      params.push(limit + 1, offset);
      const rows = await deps.emFactory().execute<
        Array<{ entity_id: string; sales_channel_id: string; language_code: string; key: string; created_at: Date | string }>
      >(
        `select r.entity_id::text as entity_id, s.sales_channel_id::text as sales_channel_id, r.language_code, r.key, r.created_at
           from blog_url_redirects r
           join ${k.table} e on e.id = r.entity_id and e.deleted_at is null
           join ${k.channels} s on s.${k.channelFk} = e.id and s.deleted_at is null
          where r.entity_kind = ? ${channelFilter}
          order by r.id asc, s.sales_channel_id asc limit ? offset ?`,
        params,
      );
      const page = rows.slice(0, limit);
      const prefixes = new Map<string, Awaited<ReturnType<BlogAddressSourceDeps['settings']['getResolved']>>>();
      const items: FormerAddress[] = [];
      for (const row of page) {
        let settings = prefixes.get(row.sales_channel_id);
        if (settings === undefined) {
          settings = await deps.settings.getResolved(row.sales_channel_id);
          prefixes.set(row.sales_channel_id, settings);
        }
        items.push({
          entityType: k.entityType,
          entityId: row.entity_id,
          salesChannelId: row.sales_channel_id,
          languageCode: row.language_code,
          logicalPath: pathOf(prefixFor(settings, row.language_code), row.key),
          createdAt: new Date(row.created_at).toISOString(),
        });
      }
      return { items, next: rows.length > limit ? String(offset + limit) : null };
    },
  };
}

/** Both blog sources: posts and categories share one URL space under the blog prefix. */
export function createBlogAddressSources(deps: BlogAddressSourceDeps): UrlAddressSource[] {
  return [createBlogAddressSource('post', deps), createBlogAddressSource('category', deps)];
}
