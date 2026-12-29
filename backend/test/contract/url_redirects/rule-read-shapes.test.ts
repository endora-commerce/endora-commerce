import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addressClassKey,
  urlRedirectListResponseSchema,
  urlRedirectRuleSchema,
  urlRedirectSimulateResponseSchema,
  urlRedirectTargetEntityTypeListResponseSchema,
  type AddressClass,
  type UrlAddressSource,
  type UrlRedirectRule,
} from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { csvLines } from '../../helpers/csv-lines.js';

/**
 * `specs/213-url-redirects/` PR-5a — the read shapes the admin screens build on
 * (`contracts/admin-api.md` §1):
 * - T154: each rule's `tier` and `health` from its channel's last compile, and the `health` filter
 *   for every value.
 * - T155: `origin=product|blog` lists the former keys their owners keep, read-only, through the
 *   address-source registry's `formerAddresses`.
 * - T156: an entity target is shown by its address (`resolvedTarget`) on list rows, hidden from the
 *   caller or not; `targetLabel` is never an address, and never there for a hidden entity.
 * - T157: `GET /target-entity-types` lists the entity types a rule's entity target may name.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const LANGUAGE = 'en-US';

const ENTITY_TYPE = 'ur5a_page';
const RESTRICTED = randomUUID();
const MISSING_LATER = randomUUID();
const BLOG_TYPE = 'ur5a_blog_entry';
const VISIBLE = randomUUID();
const HIDDEN = randomUUID();
const BLOG_ENTITY = randomUUID();

describe('url_redirects rule read shapes (213 PR-5a)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const live = new Set<string>();
  const productId = randomUUID();
  const formerKeyId = randomUUID();
  const gone = new Set<string>();
  const queue = { add: async () => ({}), close: async () => undefined };
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const compile = (channelId: string) =>
    h.container.resolve<{ compile(channelId: string): Promise<unknown> }>('urlRedirectCompileService').compile(channelId);

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectCompileQueue: queue } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 PR-5a"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelX, `ur5a-${tag}`],
    );
    const source: UrlAddressSource = {
      entityType: ENTITY_TYPE,
      changeEvents: [],
      tracksMoves: false,
      compileAddresses: async (_channel, ids) =>
        new Map(
          ids
            .filter((id) => !gone.has(id))
            .map((id) => [
              id,
              { visibility: id === RESTRICTED ? ('restricted' as const) : ('public' as const), paths: new Map([[LANGUAGE, `/page-${id.slice(0, 8)}`]]) },
            ]),
        ),
      visibleAddress: async () => null,
      classifyPaths: async (_channel, items) =>
        new Map<string, AddressClass>(
          items.filter((i) => live.has(i.logicalPath)).map((i) => [addressClassKey(i.languageCode, i.logicalPath), 'live']),
        ),
      resolveKeys: async () => new Map(),
      visibleToAdmin: async (ids) => new Set(ids.filter((id) => id !== HIDDEN)),
      missing: async (ids) => new Set(ids.filter((id) => gone.has(id))),
      formerAddresses: async () => ({ items: [], next: null }),
    };
    const registry = h.container.resolve<{ register(s: UrlAddressSource, m: string): void }>('urlAddressSourceRegistry');
    registry.register(source, 'catalog');
    // Former keys a blog keeps, as `blog` would contribute them: three, paged two at a time.
    const blogKeys = [1, 2, 3].map((n) => ({
      entityType: BLOG_TYPE,
      entityId: BLOG_ENTITY,
      salesChannelId: channelX,
      languageCode: LANGUAGE,
      logicalPath: `/blog/old-${n}-${tag}`,
      createdAt: `2026-12-0${n}T10:00:00.000Z`,
    }));
    registry.register(
      {
        ...source,
        entityType: BLOG_TYPE,
        formerAddresses: async (channelId, cursor) => {
          const from = cursor === null ? 0 : Number(cursor);
          const items = blogKeys.filter((k) => channelId === null || k.salesChannelId === channelId).slice(from, from + 2);
          return { items, next: from + 2 < blogKeys.length ? String(from + 2) : null };
        },
      },
      'blog',
    );
    // A product with one former key on the channel, kept by catalog in `product_url_redirects`.
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, created_at, updated_at)
       values (?, ?, ?, 'simple', 'active', 'PR-5a product', null, now(), now())`,
      [productId, `UR5A-${tag}`.toUpperCase(), `now-key-${tag}`],
    );
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channelX, productId]);
    await sql(
      `insert into product_url_redirects (id, product_id, sales_channel_id, language_code, key, created_at)
       values (?, ?, ?, ?, ?, '2026-12-01T09:00:00Z')`,
      [formerKeyId, productId, channelX, LANGUAGE, `old-key-${tag}`],
    );
  });

  afterAll(async () => {
    if (h) {
      await sql(`delete from url_redirect_rules where source_display like ?`, [`%${tag}%`]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channelX]);
      await sql(`delete from product_url_redirects where product_id = ?`, [productId]);
      await sql(`delete from sales_channel_products where product_id = ?`, [productId]);
      await sql(`delete from products where id = ?`, [productId]);
      await sql(`delete from sales_channels where id = ?`, [channelX]);
      await teardownBackendServer(h);
    }
  });

  const create = async (source: string, target: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelX, languageCode: LANGUAGE, matchType: 'exact', source, target, ...extra },
    });
    expect(res.statusCode, res.body).toBe(201);
    return urlRedirectRuleSchema.parse(res.json().data);
  };

  const list = async (query: string): Promise<UrlRedirectRule[]> => {
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules?${query}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return urlRedirectListResponseSchema.parse(res.json()).data;
  };

  describe('tier and health from the last compile (T154)', () => {
    const ids: Record<string, string> = {};
    const saved: Record<string, UrlRedirectRule> = {};
    const path = { kind: 'path', path: `/to-${tag}` };

    beforeAll(async () => {
      live.add(`/live-a-${tag}`).add(`/live-b-${tag}`).add(`/live-c-${tag}`);
      ids['pub'] = (saved['pub'] = await create(`/pub-${tag}`, path)).id;
      ids['stale'] = (saved['stale'] = await create(`/stale-${tag}`, path)).id;
      ids['lazy'] = (saved['lazy'] = await create(`/lazy-${tag}`, { kind: 'entity', entityType: ENTITY_TYPE, entityId: RESTRICTED })).id;
      ids['off'] = (saved['off'] = await create(`/off-${tag}`, path, { enabled: false })).id;
      ids['shadowed'] = (saved['shadowed'] = await create(`/live-a-${tag}`, path, { applies: 'if_not_found' })).id;
      ids['shadows'] = (saved['shadows'] = await create(`/live-b-${tag}`, path, { confirmShadowing: true })).id;
      ids['lazyOver'] = (saved['lazyOver'] = await create(`/live-c-${tag}`, { kind: 'entity', entityType: ENTITY_TYPE, entityId: RESTRICTED })).id;
      ids['missing'] = (saved['missing'] = await create(`/miss-${tag}`, { kind: 'entity', entityType: ENTITY_TYPE, entityId: MISSING_LATER })).id;
      ids['all'] = (saved['all'] = await create(`/all-${tag}`, path, { salesChannelId: null })).id;
      gone.add(MISSING_LATER);
    });

    const expected: Record<string, Pick<UrlRedirectRule, 'tier' | 'health'>> = {
      pub: { tier: 'public', health: 'in_force' },
      stale: { tier: 'public', health: 'in_force' },
      lazy: { tier: 'lazy', health: 'in_force_lazy' },
      off: { tier: 'none', health: 'disabled' },
      shadowed: { tier: 'none', health: 'shadowed_by_live_page' },
      shadows: { tier: 'public', health: 'shadows_live_page' },
      lazyOver: { tier: 'lazy', health: 'lazy_only_when_not_found' },
      missing: { tier: 'lazy', health: 'target_missing' },
      all: { tier: 'public', health: 'in_force' },
    };

    it('answers a save not_compiled: no compile has seen the rule yet', () => {
      for (const [key, row] of Object.entries(saved)) {
        expect(row, key).toMatchObject(key === 'off' ? { tier: 'none', health: 'disabled' } : { tier: 'none', health: 'not_compiled' });
      }
    });

    it('answers each rule its tier and health from the last compile', async () => {
      await compile(channelX);
      const rows = new Map((await list(`channelId=${channelX}&q=-${tag}&limit=200`)).map((row) => [row.id, row]));
      for (const [key, standing] of Object.entries(expected)) {
        expect(rows.get(ids[key] as string), key).toMatchObject(standing);
      }
      const single = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ids['lazy']}`, cookies: ADMIN });
      expect(single.json().data).toMatchObject(expected['lazy'] as object);
    });

    it('reads a channel rule on its own channel when no channel is asked for', async () => {
      const rows = new Map((await list(`q=-${tag}&limit=200`)).map((row) => [row.id, row]));
      expect(rows.get(ids['pub'] as string)).toMatchObject(expected['pub'] as object);
      expect(rows.get(ids['shadowed'] as string)).toMatchObject(expected['shadowed'] as object);
    });

    it('filters by every health value, paging within the filter', async () => {
      const byHealth = new Map<string, string[]>();
      for (const [key, standing] of Object.entries(expected)) {
        byHealth.set(standing.health, [...(byHealth.get(standing.health) ?? []), ids[key] as string]);
      }
      for (const [health, want] of byHealth) {
        const got = await list(`channelId=${channelX}&q=-${tag}&health=${health}&limit=200`);
        expect(got.map((r) => r.id).sort(), health).toEqual([...want].sort());
      }
      const first = await h.app.inject({ method: 'GET', url: `${BASE}/rules?channelId=${channelX}&q=-${tag}&health=in_force&limit=2&sort=source&order=asc`, cookies: ADMIN });
      const page1 = urlRedirectListResponseSchema.parse(first.json());
      expect(page1.data.map((r) => r.sourceDisplay)).toEqual([`/all-${tag}`, `/pub-${tag}`]);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await list(
        `channelId=${channelX}&q=-${tag}&health=in_force&limit=2&sort=source&order=asc&cursor=${encodeURIComponent(page1.nextCursor as string)}`,
      );
      expect(page2.map((r) => r.sourceDisplay)).toEqual([`/stale-${tag}`]);
      expect(await list(`channelId=${channelX}&q=-${tag}&health=dropped_loop`)).toEqual([]);
    });

    it('marks a rule stored before its address was protected, without a compile or a save (#3689)', async () => {
      const { id } = await create(`/before-${tag}`, path);
      await compile(channelX);
      const protectedPath = `/cart/before-${tag}`;
      await sql(
        `update url_redirect_rules set source_path = ?, source_path_folded = ?, source_display = ?,
           natural_key_hash = encode(sha256(convert_to(concat_ws(chr(10), sales_channel_id, language_code, match_type, ?::text, source_query_key), 'UTF8')), 'hex')
         where id = ?`,
        [protectedPath, protectedPath, protectedPath, protectedPath, id],
      );
      for (const filter of ['', '&health=source_protected']) {
        const rows = await list(`channelId=${channelX}&q=/before-${tag}${filter}`);
        expect(rows, filter).toMatchObject([{ id, enabled: true, tier: 'none', health: 'source_protected' }]);
      }
    });

    it('answers not_compiled for a rule changed since the last compile, until the next compile', async () => {
      const res = await h.app.inject({
        method: 'PATCH',
        url: `${BASE}/rules/${ids['stale']}`,
        cookies: ADMIN,
        payload: { salesChannelId: channelX, languageCode: LANGUAGE, matchType: 'exact', source: `/stale-${tag}`, target: { kind: 'path', path: `/to2-${tag}` }, expectedVersion: 1 },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data).toMatchObject({ tier: 'none', health: 'not_compiled' });
      expect((await list(`channelId=${channelX}&q=-${tag}&health=not_compiled`)).map((r) => r.id)).toEqual([ids['stale']]);
      await compile(channelX);
      expect((await list(`channelId=${channelX}&q=stale-${tag}`))[0]).toMatchObject({ tier: 'public', health: 'in_force' });
    });
  });

  describe('former keys kept by products and blog, read-only (T155)', () => {
    const readOnly = {
      matchType: 'exact',
      queryHandling: 'ignore',
      applies: 'if_not_found',
      statusCode: 308,
      enabled: true,
      note: null,
      tier: 'none',
      health: 'kept_by_owner',
      importId: null,
      hitCount: 0,
      lastHitAt: null,
      version: 1,
    };

    it('lists a product former key on its channel as a read-only row', async () => {
      const rows = await list(`origin=product&channelId=${channelX}&q=old-key-${tag}`);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        ...readOnly,
        origin: 'product',
        salesChannelId: channelX,
        languageCode: LANGUAGE,
        source: `/p/old-key-${tag}`,
        sourceDisplay: `/p/old-key-${tag}`,
        target: { kind: 'entity', entityType: 'product', entityId: productId },
        createdAt: '2026-12-01T09:00:00.000Z',
        updatedAt: '2026-12-01T09:00:00.000Z',
      });
      // A stable id, which is no rule's: the row cannot be read, changed or deleted as one.
      const again = await list(`origin=product&channelId=${channelX}&q=old-key-${tag}`);
      expect(again[0]?.id).toBe(rows[0]?.id);
      const single = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${rows[0]?.id}`, cookies: ADMIN });
      expect(single.statusCode).toBe(404);
      expect(await list(`origin=product&channelId=${channelX}&q=no-such-${tag}`)).toEqual([]);
    });

    it('lists the former keys blog keeps, paged across the source pages, and nothing of products', async () => {
      const first = await h.app.inject({ method: 'GET', url: `${BASE}/rules?origin=blog&channelId=${channelX}&q=${tag}&limit=2`, cookies: ADMIN });
      expect(first.statusCode, first.body).toBe(200);
      const page1 = urlRedirectListResponseSchema.parse(first.json());
      expect(page1.data.map((r) => r.source)).toEqual([`/blog/old-1-${tag}`, `/blog/old-2-${tag}`]);
      expect(page1.data.every((r) => r.origin === 'blog' && r.target.kind === 'entity')).toBe(true);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await list(`origin=blog&channelId=${channelX}&q=${tag}&limit=2&cursor=${encodeURIComponent(page1.nextCursor as string)}`);
      expect(page2.map((r) => r.source)).toEqual([`/blog/old-3-${tag}`]);
      expect(page2[0]).toMatchObject({ ...readOnly, origin: 'blog', createdAt: '2026-12-03T10:00:00.000Z' });
    });

    it('applies the other filters to the read-only rows', async () => {
      expect(await list(`origin=blog&channelId=all&q=${tag}`)).toEqual([]);
      expect(await list(`origin=blog&channelId=${channelX}&q=${tag}&matchType=prefix`)).toEqual([]);
      expect(await list(`origin=blog&channelId=${channelX}&q=${tag}&enabled=false`)).toEqual([]);
      expect(await list(`origin=blog&channelId=${channelX}&q=${tag}&health=in_force`)).toEqual([]);
      expect(await list(`origin=blog&channelId=${channelX}&q=${tag}&languageCode=de`)).toEqual([]);
      expect(await list(`origin=blog&channelId=${channelX}&q=old-2-${tag}`)).toHaveLength(1);
      expect(await list(`origin=blog&channelId=${channelX}&q=${tag}&health=kept_by_owner&targetEntityId=${BLOG_ENTITY}`)).toHaveLength(3);
      // A stored rule is never kept by an owner.
      expect(await list(`channelId=${channelX}&q=-${tag}&health=kept_by_owner`)).toEqual([]);
    });
  });

  describe('a product former key follows the seo switch (issues #3207, #3210, #3219)', () => {
    const old = `/p/old-key-${tag}`;
    // The channel prefixes its default language, and so does the page the key leads to.
    const now = `/en/p/now-key-${tag}`;
    const simulate = async () => {
      const res = await h.app.inject({ method: 'POST', url: `${BASE}/test-runs/simulate`, cookies: ADMIN, payload: { channelId: channelX, rows: [{ url: old, expected: now }] } });
      expect(res.statusCode, res.body).toBe(200);
      return urlRedirectSimulateResponseSchema.parse(res.json()).data.rows[0];
    };
    const exported = async () => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/export/url-redirects.csv?channelId=${channelX}&origin=product`, cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(200);
      const [header, ...lines] = csvLines(res.body);
      const cells = lines.find((line) => line.includes(old))?.split(',');
      return cells?.[header!.split(',').indexOf('enabled')];
    };

    it('is listed, exported and followed as a redirect while seo is on', async () => {
      const [row] = await list(`origin=product&channelId=${channelX}&q=old-key-${tag}`);
      expect(row).toMatchObject({ enabled: true, health: 'kept_by_owner' });
      expect(await exported()).toBe('true');
      expect(await simulate()).toMatchObject({
        firstStatus: 308,
        hops: 1,
        finalUrl: now,
        outcome: 'pass',
        // The hop names the read-only row of the list.
        chain: [{ url: old, status: 308, ruleId: row!.id }],
        formerKey: { entityType: 'product', redirects: true },
      });
    });

    it('is listed, exported and tested as not redirecting while seo is off', async () => {
      await withModuleOff('seo', 'deactivated', async () => {
        const [row] = await list(`origin=product&channelId=${channelX}&q=old-key-${tag}`);
        expect(row).toMatchObject({ enabled: false, health: 'kept_by_owner_inactive' });
        expect(await exported()).toBe('false');
        expect(await simulate()).toMatchObject({ firstStatus: null, hops: 0, finalUrl: old, outcome: 'fail', formerKey: { entityType: 'product', redirects: false } });
      });
    });

    it('refuses it as a target once, saying what it is', async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: `${BASE}/rules/validate`,
        cookies: ADMIN,
        payload: { salesChannelId: channelX, languageCode: LANGUAGE, matchType: 'exact', source: `/to-former-${tag}`, target: { kind: 'path', path: old } },
      });
      expect(res.statusCode, res.body).toBe(200);
      const chains = (res.json() as { data: { refusals: Array<{ code: string; details?: unknown }> } }).data.refusals.filter((r) => r.code === 'URL_REDIRECT_CHAIN');
      expect(chains).toEqual([{ code: 'URL_REDIRECT_CHAIN', details: { code: 'former_key', formerKey: true, chain: [null] } }]);
    });
  });

  describe('entity targets shown by address (T156)', () => {
    const address = (id: string) => `/page-${id.slice(0, 8)}`;
    let visibleId: string;
    let hiddenId: string;

    beforeAll(async () => {
      visibleId = (await create(`/ent-v-${tag}`, { kind: 'entity', entityType: ENTITY_TYPE, entityId: VISIBLE })).id;
      hiddenId = (await create(`/ent-h-${tag}`, { kind: 'entity', entityType: ENTITY_TYPE, entityId: HIDDEN })).id;
    });

    const locations = (row: UrlRedirectRule | undefined) => (row?.resolvedTarget ?? []).map((t) => t.location);

    it('gives every entity row its address per language, the hidden entity included, and no name of the hidden one', async () => {
      const rows = new Map((await list(`channelId=${channelX}&q=ent-&targetEntityType=${ENTITY_TYPE}&limit=200`)).map((r) => [r.id, r]));
      for (const id of [visibleId, hiddenId]) {
        const row = rows.get(id);
        expect(row?.resolvedTarget?.map((t) => t.languageCode)).toEqual([LANGUAGE]);
        const [location] = locations(row);
        expect(location).toMatch(new RegExp(`${address(id === visibleId ? VISIBLE : HIDDEN)}$`));
      }
      expect(rows.get(hiddenId)).not.toHaveProperty('targetLabel');
    });

    it('never puts an address in targetLabel', async () => {
      const rows = await list(`channelId=${channelX}&q=ent-&targetEntityType=${ENTITY_TYPE}&limit=200`);
      for (const row of rows) {
        if (row.targetLabel !== undefined) expect(row.targetLabel).not.toContain('/page-');
      }
    });

    it('answers a single entity rule its address per language, and a path rule its path', async () => {
      const single = urlRedirectRuleSchema.parse((await h.app.inject({ method: 'GET', url: `${BASE}/rules/${hiddenId}`, cookies: ADMIN })).json().data);
      expect(single.resolvedTarget?.[0]?.location).toMatch(new RegExp(`${address(HIDDEN)}$`));
      expect(single).not.toHaveProperty('targetLabel');
      const [path] = await list(`channelId=${channelX}&q=pub-${tag}`);
      // A path or URL row shows its target itself; resolvedTarget is the single read's and the entity rows'.
      expect(path).not.toHaveProperty('resolvedTarget');
    });

    it('gives a read-only former-key row the address of its entity in its language, or null where it has none', async () => {
      const [row] = await list(`origin=product&channelId=${channelX}&q=old-key-${tag}`);
      expect(row?.resolvedTarget).toHaveLength(1);
      expect(row?.resolvedTarget?.[0]?.languageCode).toBe(LANGUAGE);
      const location = row?.resolvedTarget?.[0]?.location ?? null;
      if (location !== null) expect(location).toMatch(new RegExp(`/p/now-key-${tag}$`));
    });
  });

  describe('entity target names from their owner (T159)', () => {
    // A type whose owner names its entities (contributed as `cms`, so switching `cms` off takes it
    // away), and one whose owner does not (no `labels`).
    const NAMED = 'ur159_named';
    const UNNAMED = 'ur159_unnamed';
    const named = { a: randomUUID(), b: randomUUID(), hidden: randomUUID(), unnamed: randomUUID() };
    const nameOf = (id: string) => `Entity ${id.slice(0, 8)}`;
    const calls: Array<{ ids: readonly string[]; viewer: { adminUserId: string | null }; languageCode: string }> = [];
    const ruleIds: Record<string, string> = {};

    beforeAll(async () => {
      const base: UrlAddressSource = {
        entityType: NAMED,
        changeEvents: [],
        tracksMoves: false,
        compileAddresses: async (_channel, ids) => new Map(ids.map((id) => [id, { visibility: 'public' as const, paths: new Map([[LANGUAGE, `/named-${id.slice(0, 8)}`]]) }])),
        visibleAddress: async () => null,
        classifyPaths: async () => new Map(),
        resolveKeys: async () => new Map(),
        visibleToAdmin: async (ids) => new Set(ids.filter((id) => id !== named.hidden)),
        missing: async () => new Set(),
        formerAddresses: async () => ({ items: [], next: null }),
      };
      const registry = h.container.resolve<{ register(s: UrlAddressSource, m: string): void }>('urlAddressSourceRegistry');
      registry.register(
        {
          ...base,
          // Names only for ids the viewer may see.
          labels: async (ids: readonly string[], viewer: { adminUserId: string | null }, languageCode: string) => {
            calls.push({ ids: [...ids], viewer, languageCode });
            return new Map(ids.filter((id) => id !== named.hidden).map((id) => [id, nameOf(id)]));
          },
        } as UrlAddressSource,
        'cms',
      );
      registry.register({ ...base, entityType: UNNAMED }, 'catalog');
      for (const key of ['a', 'b', 'hidden'] as const) {
        ruleIds[key] = (await create(`/n159-${key}-${tag}`, { kind: 'entity', entityType: NAMED, entityId: named[key] })).id;
      }
      ruleIds['unnamed'] = (await create(`/n159-unnamed-${tag}`, { kind: 'entity', entityType: UNNAMED, entityId: named.unnamed })).id;
      ruleIds['path'] = (await create(`/n159-path-${tag}`, { kind: 'path', path: `/to-${tag}` })).id;
    });

    const byId = (rows: UrlRedirectRule[]) => new Map(rows.map((row) => [row.id, row]));

    it('names each visible entity of a list page from one call per entity type, and no hidden one', async () => {
      calls.length = 0;
      const rows = byId(await list(`channelId=${channelX}&q=n159-&limit=50`));
      expect(rows.get(ruleIds['a'] as string)?.targetLabel).toBe(nameOf(named.a));
      expect(rows.get(ruleIds['b'] as string)?.targetLabel).toBe(nameOf(named.b));
      expect(rows.get(ruleIds['hidden'] as string)).not.toHaveProperty('targetLabel');
      // The address is shown all the same, and the name is never it.
      expect(rows.get(ruleIds['hidden'] as string)?.resolvedTarget?.[0]?.location).toMatch(/\/named-/);
      expect(calls).toHaveLength(1);
      expect([...(calls[0]?.ids ?? [])].sort()).toEqual([named.a, named.b, named.hidden].sort());
      expect(calls[0]?.viewer.adminUserId).toEqual(expect.any(String));
      expect(calls[0]?.languageCode).toBe(LANGUAGE);
    });

    it('gives no name where the owner supplies none, and none to a path target', async () => {
      const rows = byId(await list(`channelId=${channelX}&q=n159-&limit=50`));
      expect(rows.get(ruleIds['unnamed'] as string)).not.toHaveProperty('targetLabel');
      expect(rows.get(ruleIds['path'] as string)).not.toHaveProperty('targetLabel');
    });

    it('names the entity of a single rule, and not a hidden one', async () => {
      calls.length = 0;
      const one = async (id: string) =>
        urlRedirectRuleSchema.parse((await h.app.inject({ method: 'GET', url: `${BASE}/rules/${id}`, cookies: ADMIN })).json().data);
      expect((await one(ruleIds['a'] as string)).targetLabel).toBe(nameOf(named.a));
      expect(await one(ruleIds['hidden'] as string)).not.toHaveProperty('targetLabel');
      expect(calls).toHaveLength(2);
      expect(calls.every((call) => call.languageCode === LANGUAGE)).toBe(true);
    });

    it('gives no name while the owner is switched off, and does not ask it', async () => {
      calls.length = 0;
      const [rows, single] = await withModuleOff('cms', 'deactivated', async () => [
        byId(await list(`channelId=${channelX}&q=n159-&limit=50`)),
        (await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ruleIds['a']}`, cookies: ADMIN })).json().data,
      ]);
      expect(rows.get(ruleIds['a'] as string)).not.toHaveProperty('targetLabel');
      expect(single).not.toHaveProperty('targetLabel');
      expect(calls).toHaveLength(0);
    });
  });

  describe('the entity target types (T157)', () => {
    const types = async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/target-entity-types`, cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(200);
      return urlRedirectTargetEntityTypeListResponseSchema.parse(res.json()).data.map((t) => t.entityType);
    };

    it('lists every registered type whose owner is present, ordered by name', async () => {
      const listed = await types();
      expect(listed).toEqual(expect.arrayContaining(['blog_category', 'blog_post', 'cms_page', 'product', ENTITY_TYPE, BLOG_TYPE]));
      expect(listed).toEqual([...listed].sort());
    });

    it('leaves out the types of an owner switched off', async () => {
      const off = await withModuleOff('blog', 'deactivated', types);
      expect(off).not.toContain('blog_post');
      expect(off).not.toContain(BLOG_TYPE);
      expect(off).toContain('product');
    });

    it('asks for url_redirects:read', async () => {
      expect((await h.app.inject({ method: 'GET', url: `${BASE}/target-entity-types` })).statusCode).toBe(401);
    });
  });
});
