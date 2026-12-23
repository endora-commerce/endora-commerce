import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { categoryKeyResolutionSchema, matchRedirect, type CategoryKeyResolution, type CompiledRedirectMap } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { confineReconcile } from './helpers.js';

/**
 * Feature 214 (T054; US6; SC-007; ruling OQ-5 condition 2) — category URL keys with spec 213's
 * `url_redirects` installed: what a key change leaves at the old address, and that 214's own
 * answers (the resolve's 308/307, the upgrade's legacy spellings) are never pre-empted by a rule.
 *
 * Every category address here is answered from two places, in this order on the storefront: the
 * compiled redirect map `url_redirects` serves the middleware (`matchRedirect`), then catalog's
 * resolve. A case below asserts both.
 *
 * Automatic category rules come from catalog's `category` address source (spec 213's T041b, 214
 * T051/T052), shipped with 214's T061 release-gate test in the merge request after 214's integration
 * MR (coordinator ruling, 2026-12-18). Its rules are exact, language-scoped and "only when not found":
 * one whose source is still a current key of a category at that (channel, language) is compiled out
 * as live (214 §6), so 214's own 308/307 answers there and the rule is dormant.
 *
 * The reconcile is confined to this file's channel and categories (`confineReconcile`): the database
 * is shared, and a pass would otherwise read and record every category on every channel.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };

describe('214 T054 — category URL key moves with url_redirects installed', () => {
  let h: BackendServerHandle;
  /** The reconcile queue's jobs; the test runs a job's drain itself, as the worker would. */
  const jobs: Array<{ name: string; data: { entityType: string }; options: { delay?: number } }> = [];
  const queue = {
    add: async (name: string, data: { entityType: string }, options: { delay?: number }) => {
      jobs.push({ name, data, options });
      return {};
    },
    close: async () => undefined,
    upsertJobScheduler: async () => undefined,
  };
  const tag = randomUUID().replace(/-/g, '').slice(0, 8);
  const prefix = `url_redirects:test-${tag}:`;
  const SETTING = 'url_redirects.case_sensitive';
  const k = (base: string): string => `t214m-${tag}-${base}`;
  const categories: string[] = [];
  const web = { id: randomUUID(), code: `t214m-${tag}-web` };

  const sql = <T = unknown>(text: string, params: unknown[] = []) => h.em().fork().getConnection().execute(text, params) as Promise<T>;
  const reconciler = () => h.container.resolve<{ periodic(): Promise<unknown>; drain(entityType: string): Promise<unknown> }>('urlRedirectReconcileService');
  const reconcile = () => reconciler().periodic();
  const compile = async () => {
    const compiled = await h.container
      .resolve<{
        compile(channelId: string): Promise<{ publicMap: CompiledRedirectMap; warnings: ReadonlyArray<{ ruleId: string; code: string }> } | null>;
      }>('urlRedirectCompileService')
      .compile(web.id);
    return compiled!;
  };
  const publicMap = async (): Promise<CompiledRedirectMap> => (await compile()).publicMap;
  /** The middleware's question for `/<prefix>/c/<key>` on the web channel. */
  const ask = (map: CompiledRedirectMap, key: string, language: 'en-US' | 'pl-PL') => {
    const prefix = language === 'en-US' ? '/en' : '/pl';
    const logicalPath = `/c/${encodeURIComponent(key)}`;
    return matchRedirect(map, { rawPath: `${prefix}${logicalPath}`, search: '', language: { code: language, logicalPath, prefix } });
  };
  /** The rules to a category on the web channel (categories have addresses on every channel, so automatic rules too). */
  const rulesTo = async (categoryId: string) =>
    sql<Array<{ id: string }>>(`select id from url_redirect_rules where target_entity_type = 'category' and target_entity_id = ? and sales_channel_id = ?`, [
      categoryId,
      web.id,
    ]);
  /** The automatic rules to a category, as `language source applies`, sorted. */
  const automaticTo = async (categoryId: string) =>
    (
      await sql<Array<{ language_code: string; source_path: string; applies: string; status_code: number }>>(
        `select language_code, source_path, applies, status_code from url_redirect_rules
          where origin = 'automatic' and target_entity_type = 'category' and target_entity_id = ? and sales_channel_id = ?`,
        [categoryId, web.id],
      )
    )
      .map((r) => `${r.language_code} ${r.source_path} ${r.applies} ${r.status_code}`)
      .sort();
  /** A category written by SQL, as the database held it before 214's upgrade or after a lost event. */
  async function insertCategory(slug: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into categories (id, name, slug, sort_order, is_active, custom_field_values, created_at, updated_at)
       values (?, ?::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
      [id, JSON.stringify({ 'en-US': slug }), slug],
    );
    categories.push(id);
    return id;
  }
  /** What 214's upgrade leaves for one category: its new Global key and the rename record. */
  async function upgradeRename(id: string, oldSlug: string, newSlug: string, reason: 'grammar' | 'duplicate', legacyRedirect: boolean): Promise<void> {
    await sql(`update categories set slug = ?, updated_at = now() where id = ?`, [newSlug, id]);
    await sql(
      // Announced already: the announcer's events are not this file's subject.
      `insert into category_upgrade_slug_renames (id, category_id, old_slug, new_slug, reason, tie, legacy_redirect, renamed_at, announced_at)
       values (?, ?, ?, ?, ?, false, ?, now(), now())`,
      [randomUUID(), id, oldSlug, newSlug, reason, legacyRedirect],
    );
  }
  const setCaseSensitive = async (value: boolean | null) => {
    const res =
      value === null
        ? await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${SETTING}/values?salesChannelCodes=${web.code}`, cookies: ADMIN })
        : await h.app.inject({
            method: 'PUT',
            url: `/api/v1/admin/settings/${SETTING}/value`,
            cookies: ADMIN,
            payload: { scope: 'subset', salesChannelCodes: [web.code], value },
          });
    expect(res.statusCode, res.body).toBeLessThan(300);
  };

  async function resolveRaw(key: string, language: string) {
    return h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/categories/resolve/${encodeURIComponent(key)}?channel=${web.code}&language=${language}`,
      headers: { 'x-sales-channel': web.code },
    });
  }

  async function resolve(key: string, language: string): Promise<CategoryKeyResolution> {
    const res = await resolveRaw(key, language);
    expect(res.statusCode, `${key}/${language}: ${res.body}`).toBe(200);
    return categoryKeyResolutionSchema.parse((res.json() as { data: unknown }).data);
  }

  async function create(slug: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/categories',
      cookies: ADMIN,
      payload: { name: { 'en-US': slug }, slug, ...extra },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json().data as { id: string }).id;
    categories.push(id);
    return id;
  }

  async function patch(id: string, payload: Record<string, unknown>): Promise<void> {
    const res = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/categories/${id}`, cookies: ADMIN, payload });
    expect(res.statusCode, res.body).toBe(200);
  }

  beforeAll(async () => {
    h = await setupBackendServer({
      moduleOverrides: { urlRedirectReconcileQueue: queue, urlRedirectReconcileKeyPrefix: prefix },
    });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, prefix_default_language, active, created_at, updated_at)
       values (?, ?, '{"en-US":"T214 moves"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, true, now(), now())`,
      [web.id, web.code],
    );
    confineReconcile(h, { channelIds: [web.id], ownIds: () => categories });
  });

  beforeEach(() => {
    jobs.length = 0;
  });

  afterAll(async () => {
    if (!h) return;
    await setCaseSensitive(null).catch(() => undefined);
    const keys = await h.redis.keys(`${prefix}*`);
    if (keys.length > 0) await h.redis.del(keys);
    for (const id of [...categories].reverse()) {
      await sql(`delete from category_upgrade_slug_renames where category_id = ?`, [id]);
      await sql(`delete from categories where id = ?`, [id]);
    }
    // The reconcile is confined to the web channel: deleting by channel removes every rule and known row.
    await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [web.id]);
    await sql(`delete from url_redirect_known_addresses where sales_channel_id = ?`, [web.id]);
    await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [web.id]);
    await sql(`delete from sales_channels where id = ?`, [web.id]);
    await teardownBackendServer(h);
  });

  it('a Global key overridden at en by a new Channel × language key: no rule answers /en/c/<global>, 214\'s own 308 does', async () => {
    const id = await create(k('drills'));
    await reconcile();
    await patch(id, { channelUrlKeys: [{ channelId: web.id, languageCode: 'en-US', key: k('drills-en') }] });
    await reconcile();

    // The Global key is still a current key of the category at en, so it is live: the automatic
    // rule the move leaves there is compiled out, never in the map (214 §6).
    const { publicMap: map, warnings } = await compile();
    for (const rule of await rulesTo(id)) expect(warnings).toContainEqual({ ruleId: rule.id, code: 'shadowed_by_live_page' });
    expect(ask(map, k('drills'), 'en-US')).toBeNull();
    expect(await resolve(k('drills'), 'en-US')).toEqual({
      kind: 'redirect',
      key: k('drills-en'),
      languageCode: 'en-US',
      path: `/en/c/${k('drills-en')}`,
      permanent: true,
    });
    // pl still uses the Global key.
    expect(await resolve(k('drills'), 'pl-PL')).toMatchObject({ kind: 'category', categoryId: id });
  });

  it('a former key taken by another category: that category is served there, no rule answers first', async () => {
    const mover = await create(k('saws'));
    await reconcile();
    await patch(mover, { slug: k('saws-new') });
    await reconcile();
    // The move left an automatic rule at the former key, to the mover: taking that key asks for
    // confirmation (214 research R-19, an "only when not found" rule the new page will shadow).
    const refused = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/categories',
      cookies: ADMIN,
      payload: { name: { 'en-US': k('saws') }, slug: k('saws') },
    });
    expect(refused.statusCode, refused.body).toBe(409);
    const shadows = (refused.json() as { error: { code: string; details: { shadows: Array<{ channelId: string; key: string; applies: string }> } } }).error;
    expect(shadows.code).toBe('CATEGORY_URL_KEY_SHADOWS_REDIRECT');
    expect(shadows.details.shadows.filter((shadow) => shadow.channelId === web.id)).toHaveLength(2);
    expect(new Set(shadows.details.shadows.map((shadow) => `${shadow.key} ${shadow.applies}`))).toEqual(new Set([`${k('saws')} if_not_found`]));
    const taker = await create(k('saws'), { confirmRedirectShadows: [k('saws')] });
    await reconcile();

    const map = await publicMap();
    for (const language of ['pl-PL', 'en-US'] as const) {
      expect(ask(map, k('saws'), language)).toBeNull();
      expect(await resolve(k('saws'), language)).toMatchObject({ kind: 'category', categoryId: taker, key: k('saws') });
      expect(await resolve(k('saws-new'), language)).toMatchObject({ kind: 'category', categoryId: mover });
    }
  });

  it('url_redirects off during a change: no rule, none after re-enable; a former key answers 404 unless it is still current (SC-007)', async () => {
    const id = await create(k('hammers'));
    await patch(id, { channelUrlKeys: [{ channelId: web.id, languageCode: 'en-US', key: k('hammers-en') }] });
    await reconcile();

    await withModuleOff('url_redirects', 'deactivated', async () => {
      // The en key moves, the Global key moves: both old texts are someone's former address now.
      await patch(id, { slug: k('hammers-new'), channelUrlKeys: [{ channelId: web.id, languageCode: 'en-US', key: k('hammers-en-new') }] });
    });
    // Back on: the first pass records today's addresses as the baseline (213 Story 4 scenario 6).
    await reconcile();

    expect(await rulesTo(id)).toEqual([]);
    const map = await publicMap();
    expect(ask(map, k('hammers-en'), 'en-US')).toBeNull();
    expect(ask(map, k('hammers'), 'pl-PL')).toBeNull();
    // No longer a key of anything: 404.
    for (const [key, language] of [
      [k('hammers-en'), 'en-US'],
      [k('hammers'), 'pl-PL'],
      [k('hammers'), 'en-US'],
    ] as const) {
      const res = await resolveRaw(key, language);
      expect(res.statusCode, `${key}/${language}: ${res.body}`).toBe(404);
    }
    // Still current: the new Global key at en is overridden, so 214 answers its own 308.
    expect(await resolve(k('hammers-new'), 'en-US')).toEqual({
      kind: 'redirect',
      key: k('hammers-en-new'),
      languageCode: 'en-US',
      path: `/en/c/${k('hammers-en-new')}`,
      permanent: true,
    });
  });

  it('a legacy spelling under the default case-insensitive matching: no rule answers /c/<Spelling>, the resolve\'s exact legacy lookup does (OQ-5 condition 2)', async () => {
    const id = await create(k('akcesoria'));
    const spelling = `T214M_${tag}_Akcesoria`;
    await sql(
      `insert into category_upgrade_slug_renames (id, category_id, old_slug, new_slug, reason, tie, legacy_redirect, renamed_at)
       values (?, ?, ?, ?, 'grammar', false, true, now())`,
      [randomUUID(), id, spelling, k('akcesoria')],
    );
    await reconcile();

    const map = await publicMap();
    expect(ask(map, spelling, 'pl-PL')).toBeNull();
    expect(ask(map, spelling.toLowerCase(), 'pl-PL')).toBeNull();
    expect(await resolve(spelling, 'pl-PL')).toEqual({
      kind: 'redirect',
      key: k('akcesoria'),
      languageCode: 'pl-PL',
      path: `/pl/c/${k('akcesoria')}`,
      permanent: true,
    });
  });

  it('a Channel × language key change leaves an automatic rule from /en/c/<old> (en) to the category within 60 s, driven by category.url_keys.updated.v1 alone', async () => {
    const id = await create(k('drivers'));
    await patch(id, { channelUrlKeys: [{ channelId: web.id, languageCode: 'en-US', key: k('drivers-en') }] });
    await reconcile();
    // The create bound the category to the default channel, a membership change that asks for the
    // whole type (T041c); this case reads what the key change alone asks for.
    await h.redis.del(`${prefix}reconcile-pending:category`);
    jobs.length = 0;
    const seen: string[] = [];
    const listen = (event: string) =>
      h.eventBus.on(event as never, ((payload: { categoryId?: string }) => {
        if (payload.categoryId === id) seen.push(event);
      }) as never);
    const stops = [listen('category.updated.v1'), listen('category.url_keys.updated.v1')];
    const started = performance.now();
    try {
      await patch(id, { channelUrlKeys: [{ channelId: web.id, languageCode: 'en-US', key: k('drivers-en-new') }] });
      await vi.waitFor(() => expect(jobs.some((job) => job.data.entityType === 'category')).toBe(true));
    } finally {
      for (const stop of stops) stop();
    }
    expect(seen).toEqual(['category.url_keys.updated.v1']);
    // The category the event names, never the whole type.
    const pending = await h.redis.smembers(`${prefix}reconcile-pending:category`);
    expect(pending).toContain(id);
    expect(pending).not.toContain('*');
    const delay = jobs.find((job) => job.data.entityType === 'category')!.options.delay;
    expect(delay).toBe(2_000);
    await reconciler().drain('category');
    expect(performance.now() - started + delay!).toBeLessThan(60_000);

    expect(await automaticTo(id)).toEqual([`en-US /c/${k('drivers-en')} if_not_found 308`]);
    const map = await publicMap();
    expect(ask(map, k('drivers-en'), 'en-US')).toMatchObject({ kind: 'redirect', status: 308, location: `/en/c/${k('drivers-en-new')}` });
    // pl never had that key: nothing there.
    expect(ask(map, k('drivers-en'), 'pl-PL')).toBeNull();
    expect(await resolve(k('drivers-en-new'), 'en-US')).toMatchObject({ kind: 'category', categoryId: id });
  });

  it('the same change with the event dropped leaves the rule after the next periodic reconcile', async () => {
    const id = await create(k('grinders'));
    await patch(id, { channelUrlKeys: [{ channelId: web.id, languageCode: 'en-US', key: k('grinders-en') }] });
    await reconcile();
    // The key row changed with no event at all, as a save whose event was lost would leave it.
    await sql(`update category_url_keys set key = ?, updated_at = now() where category_id = ? and sales_channel_id = ? and language_code = 'en-US'`, [
      k('grinders-en-new'),
      id,
      web.id,
    ]);
    expect(await automaticTo(id)).toEqual([]);
    await reconcile();
    expect(await automaticTo(id)).toEqual([`en-US /c/${k('grinders-en')} if_not_found 308`]);
    expect(ask(await publicMap(), k('grinders-en'), 'en-US')).toMatchObject({ location: `/en/c/${k('grinders-en-new')}` });
  });

  it('a → b → c leaves two rules, both to the category, each one hop', async () => {
    const id = await create(k('ab-a'));
    await reconcile();
    await patch(id, { slug: k('ab-b') });
    await reconcile();
    await patch(id, { slug: k('ab-c') });
    await reconcile();

    // Per language of the channel: one rule from a, one from b, both to the category.
    expect(await automaticTo(id)).toEqual(
      [
        `en-US /c/${k('ab-a')} if_not_found 308`,
        `en-US /c/${k('ab-b')} if_not_found 308`,
        `pl-PL /c/${k('ab-a')} if_not_found 308`,
        `pl-PL /c/${k('ab-b')} if_not_found 308`,
      ].sort(),
    );
    const map = await publicMap();
    for (const [language, prefixed] of [
      ['pl-PL', '/pl'],
      ['en-US', '/en'],
    ] as const) {
      for (const former of [k('ab-a'), k('ab-b')]) {
        expect(ask(map, former, language)).toMatchObject({ kind: 'redirect', status: 308, location: `${prefixed}/c/${k('ab-c')}` });
      }
      // The location is served: one hop.
      expect(ask(map, k('ab-c'), language)).toBeNull();
      expect(await resolve(k('ab-c'), language)).toMatchObject({ kind: 'category', categoryId: id });
    }
  });

  it("with url_redirects installed when 214's upgrade runs: a renamed duplicate leaves a dormant if_not_found rule from its old path (the kept category is live there); a respelled slug leaves an if_not_found rule to the category the legacy 308 names", async () => {
    // Before the upgrade: url_redirects knew the duplicate at the shared slug, and the old spelling.
    // (Two live categories cannot share a slug once 214's index exists, so the kept one is written
    // with the upgrade's rename; what the reconcile then sees is what the upgrade leaves.)
    const duplicate = await insertCategory(k('dup'));
    const spelling = `T214M_${tag}_Narzedzia`;
    const respelled = await insertCategory(spelling);
    await reconcile();

    await upgradeRename(duplicate, k('dup'), k('dup-2'), 'duplicate', false);
    const kept = await insertCategory(k('dup'));
    await upgradeRename(respelled, spelling, k('narzedzia'), 'grammar', true);
    await reconcile();

    expect(await automaticTo(duplicate)).toEqual([`en-US /c/${k('dup')} if_not_found 308`, `pl-PL /c/${k('dup')} if_not_found 308`]);
    const { publicMap: map, warnings } = await compile();
    // Dormant: the kept category is live at the old path, which it already served before the upgrade.
    for (const rule of await rulesTo(duplicate)) expect(warnings).toContainEqual({ ruleId: rule.id, code: 'shadowed_by_live_page' });
    for (const language of ['pl-PL', 'en-US'] as const) {
      expect(ask(map, k('dup'), language)).toBeNull();
      expect(await resolve(k('dup'), language)).toMatchObject({ kind: 'category', categoryId: kept });
    }

    expect(await automaticTo(respelled)).toEqual([`en-US /c/${spelling} if_not_found 308`, `pl-PL /c/${spelling} if_not_found 308`]);
    // The map answers first, to where the resolve's legacy 308 points.
    const legacy = await resolve(spelling, 'pl-PL');
    expect(legacy).toEqual({ kind: 'redirect', key: k('narzedzia'), languageCode: 'pl-PL', path: `/pl/c/${k('narzedzia')}`, permanent: true });
    expect(ask(map, spelling, 'pl-PL')).toMatchObject({ kind: 'redirect', status: 308, location: legacy.kind === 'redirect' ? legacy.path : '' });
  });

  it('url_redirects.case_sensitive on: the automatic rule for /c/<Spelling> answers before the resolve, to the same category in one hop; off, it is stored lower-cased, compiled out as live, and the resolve answers', async () => {
    const spelling = `T214M-${tag}-Osprzet`;
    const id = await insertCategory(spelling);
    await reconcile();
    await upgradeRename(id, spelling, k('osprzet'), 'grammar', true);
    expect(spelling.toLowerCase()).toBe(k('osprzet'));
    await reconcile();

    expect(await automaticTo(id)).toEqual([`en-US /c/${spelling} if_not_found 308`, `pl-PL /c/${spelling} if_not_found 308`]);
    const folded = await sql<Array<{ source_path_folded: string }>>(
      `select distinct source_path_folded from url_redirect_rules where origin = 'automatic' and target_entity_id = ?`,
      [id],
    );
    expect(folded).toEqual([{ source_path_folded: `/c/${k('osprzet')}` }]);
    const legacy = { kind: 'redirect', key: k('osprzet'), languageCode: 'pl-PL', path: `/pl/c/${k('osprzet')}`, permanent: true };

    // Off (the default): the folded source is the live key, so the rule is compiled out.
    const off = await compile();
    for (const rule of await rulesTo(id)) expect(off.warnings).toContainEqual({ ruleId: rule.id, code: 'shadowed_by_live_page' });
    expect(ask(off.publicMap, spelling, 'pl-PL')).toBeNull();
    expect(await resolve(spelling, 'pl-PL')).toEqual(legacy);

    // On: `/c/<Spelling>` is another address than the live key, and the rule answers first.
    await setCaseSensitive(true);
    try {
      const on = await compile();
      expect(ask(on.publicMap, spelling, 'pl-PL')).toMatchObject({ kind: 'redirect', status: 308, location: legacy.path });
      expect(ask(on.publicMap, k('osprzet'), 'pl-PL')).toBeNull();
      expect(await resolve(k('osprzet'), 'pl-PL')).toMatchObject({ kind: 'category', categoryId: id });
    } finally {
      await setCaseSensitive(null);
    }
  });
});
