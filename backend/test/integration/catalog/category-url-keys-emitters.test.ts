import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Meilisearch } from 'meilisearch';
import { categoryLogicalPath, categoryPath, slugify, type CategoryKeyResolution, type CategoryNode } from '@endora-commerce/contracts';
import { Migration20261217T205641CatalogCategoryUrlKeys } from '@endora-commerce/mod-catalog/migrations';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CategoryEmitterFixture, type EmitterChannel } from '../../helpers/category-url-key-emitters-fixture.js';
import { CategoryUpgradeAnnouncer } from '../../../../packages/modules/catalog/src/backend/workers/category-upgrade-announce-worker.js';
import { MegamenuCache } from '../../../../packages/modules/megamenu/src/backend/services/megamenu-cache.js';
import { indexUidFor } from '../../../../packages/modules/search/src/backend/services/search-indexer.js';

const meilisearchHost = process.env['MEILISEARCH_URL'] ?? 'http://localhost:7700';
const meilisearchKey = process.env['MEILISEARCH_API_KEY'] ?? 'devMasterKeyChangeMe';

/**
 * Feature 214 (T037; SC-001, SC-002; FR-011, FR-026, FR-031; review S2; ruling OQ-5 condition 4)
 * — every backend emitter of a category address agrees with the resolve:
 *
 * - the tree, the megamenu and the backend sitemap name the same categories, and **every** URL they
 *   emit is the effective key at its channel and language — resolving it serves the category, never
 *   a redirect (SC-002: 100 % on effective keys, with narrower keys set);
 * - after an upgrade rename (simulated as the migration writes it: the slug changed outside the
 *   writer and a record row left unannounced) and the announcement job: the cached menus are gone
 *   from Redis and rebuild with the new link, the sitemaps are stale and regenerate with the new URL,
 *   the topmost renamed category is announced with `category.updated.v1` (the event search re-indexes
 *   the subtree on), and the old spelling answers 308;
 * - no recorded old spelling appears in a sitemap, a canonical, an alternate, `x-default`, a menu or
 *   the tree, before or after the announcement.
 */
describe('214 T037 — the emitters on effective keys, before and after the upgrade', () => {
  let h: BackendServerHandle;
  let f: CategoryEmitterFixture;
  const stamp = `t214e-${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const k = (base: string): string => `${stamp}-${base}`;
  let web: EmitterChannel;
  let b2b: EmitterChannel;
  let root: string;
  let plain: string;
  let narrowed: string;
  let renamed: string;
  const oldSpelling = `${stamp.toUpperCase()}_Narzedzia`;

  /** Every (channel, language) URL of our categories each emitter gives, as logical keys. */
  async function emitted(channel: EmitterChannel, language: string): Promise<{ tree: string[]; menu: string[]; sitemap: string[] }> {
    const tree = (await f.ourNodes(channel, language)).map((node) => categoryLogicalPath(node.urlKey));
    const menu = (await f.menuUrls(channel, language)).filter((url) => url.includes(stamp) || url.includes(stamp.toUpperCase()));
    const prefix = language === 'pl-PL' ? '/pl' : '/en';
    const sitemap = [...(await f.servedSitemap(channel)).matchAll(/<loc>[^<]*?(\/[a-z]{2}(?:-[a-z0-9]+)?)(\/c\/[^<]+)<\/loc>/g)]
      .filter((match) => match[1] === prefix && match[2]!.includes(stamp))
      .map((match) => match[2]!);
    return { tree, menu, sitemap };
  }

  /** Each logical path served (never redirected) at (C, L), and the category it serves. */
  async function served(paths: readonly string[], channel: EmitterChannel, language: string): Promise<string[]> {
    const ids: string[] = [];
    for (const path of paths) {
      const key = decodeURIComponent(path.replace(/^\/c\//, ''));
      const answer = await f.resolve(key, channel, language);
      expect(answer.kind, `${path} at ${channel.code}/${language}`).toBe('category');
      if (answer.kind === 'category') ids.push(answer.categoryId);
    }
    return ids.sort();
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    f = new CategoryEmitterFixture(h, stamp);
    web = await f.channel('web', ['pl-PL', 'en-US'], 'pl-PL');
    b2b = await f.channel('b2b', ['en-US'], 'en-US');
    root = await f.category(k('root'));
    plain = await f.category(k('plain'), { parentCategoryId: root });
    narrowed = await f.category(k('narrowed'), {
      parentCategoryId: root,
      channelUrlKeys: [
        { channelId: web.id, key: k('narrowed-web') },
        { channelId: web.id, languageCode: 'en-US', key: k('narrowed-en') },
        { channelId: b2b.id, key: k('narrowed-b2b') },
      ],
    });
    renamed = await f.category(k('narzedzia-pre'), { parentCategoryId: root });
    await f.menu(web, root);
    await f.menu(b2b, root);
  });

  afterAll(async () => {
    if (!h) return;
    await f.cleanup();
    await teardownBackendServer(h);
  });

  const scopes = (): Array<[EmitterChannel, string]> => [
    [web, 'pl-PL'],
    [web, 'en-US'],
    [b2b, 'en-US'],
  ];

  it('the tree, the menu and the sitemap name the same categories, every URL on the effective key (SC-002)', async () => {
    const expected = [root, plain, narrowed, renamed].sort();
    for (const [channel, language] of scopes()) {
      const urls = await emitted(channel, language);
      expect(await served(urls.tree, channel, language), `tree ${channel.code}/${language}`).toEqual(expected);
      expect(await served(urls.menu, channel, language), `menu ${channel.code}/${language}`).toEqual(expected.filter((id) => id !== root));
      expect(await served(urls.sitemap, channel, language), `sitemap ${channel.code}/${language}`).toEqual(expected);
    }
    // The narrower keys are what the emitters use.
    expect((await emitted(web, 'en-US')).menu).toContain(`/c/${k('narrowed-en')}`);
    expect((await emitted(web, 'pl-PL')).sitemap).toContain(`/c/${k('narrowed-web')}`);
    expect((await emitted(b2b, 'en-US')).tree).toContain(`/c/${k('narrowed-b2b')}`);
  });

  it('after an upgrade rename and the announcement, every emitter catches up and the old spelling answers 308 (S2)', async () => {
    // Warm the menu cache and the sitemaps on the slug before the upgrade.
    for (const [channel, language] of scopes()) await f.menuUrls(channel, language);
    for (const channel of [web, b2b]) await f.sitemap(channel);
    expect(await h.redis.exists(MegamenuCache.composeKey(web.code, 'pl-PL'))).toBe(1);
    for (const channel of [web, b2b]) expect(await f.sitemapGeneratedAt(channel)).toBeGreaterThan(0);

    // What the migration writes: the slug outside the writer, one unannounced record row.
    await f.sql(`update "categories" set "slug" = ? where "id" = ?`, [k('narzedzia'), renamed]);
    await f.recordRename(renamed, oldSpelling, k('narzedzia'), true);

    const announced: Array<[string, string]> = [];
    const offs = ['category.updated.v1', 'category.url_keys.updated.v1'].map((name) =>
      h.eventBus.on(name as never, (payload: unknown) => {
        announced.push([name, (payload as { categoryId: string }).categoryId]);
      }),
    );
    try {
      await new CategoryUpgradeAnnouncer({ emFactory: () => h.em().fork(), eventBus: h.eventBus, batch: (fn) => fn() }).run();
      await expect.poll(() => announced.some(([name, id]) => name === 'category.updated.v1' && id === renamed)).toBe(true);
    } finally {
      for (const off of offs) off();
    }

    await expect.poll(async () => h.redis.exists(MegamenuCache.composeKey(web.code, 'pl-PL'))).toBe(0);
    // Only `category.updated.v1` was announced here, so this is its stale mark.
    for (const channel of [web, b2b]) await expect.poll(() => f.sitemapGeneratedAt(channel)).toBe(0);
    for (const [channel, language] of scopes()) {
      const urls = await emitted(channel, language);
      expect(urls.menu).toContain(`/c/${k('narzedzia')}`);
      expect(urls.menu).not.toContain(`/c/${k('narzedzia-pre')}`);
      expect(urls.sitemap).toContain(`/c/${k('narzedzia')}`);
      expect(urls.sitemap).not.toContain(`/c/${k('narzedzia-pre')}`);
      expect(urls.tree).toContain(`/c/${k('narzedzia')}`);
      expect(await f.resolve(oldSpelling, channel, language)).toMatchObject({ kind: 'redirect', key: k('narzedzia'), permanent: true });
    }
  });

  it('no recorded old spelling is emitted anywhere (ruling OQ-5 condition 4)', async () => {
    for (const [channel, language] of scopes()) {
      const urls = await emitted(channel, language);
      const page = await f.resolve(k('narzedzia'), channel, language);
      const text = [...urls.tree, ...urls.menu, ...urls.sitemap, JSON.stringify(page)].join('\n').toLowerCase();
      expect(text.includes(oldSpelling.toLowerCase()), `${channel.code}/${language}`).toBe(false);
    }
  });
});

/**
 * Feature 214 (T037) — SC-001 and SC-002 over the fixture spec.md names: 2 000 categories, 3 sales
 * channels × 3 languages, two pairs of duplicate slugs with distinct sort orders, three slugs outside
 * the key grammar, and narrower keys on 30 % of the categories. A third duplicate pair sits under
 * siblings with an equal `sort_order`: SC-001 excludes such a tie and lists it, so the test asserts
 * the list.
 *
 * **The upgrade is the real migration.** The fixture is seeded on the schema the previous migration
 * leaves — the per-parent index back, the Global-key index gone; `category_url_keys` stays, because
 * every read under test selects from it and it holds no row of this fixture — and then the class's
 * `up()` runs, committed, inside one transaction (it takes a table lock). Its data step reads every
 * live category of the worker's database; the rows other files leave are inside the grammar and
 * unique, so it changes none of them. `afterAll` puts the Global-key index back even when a case
 * failed half-way.
 *
 * **Before** is what the emitters answered on the seeded schema, and the category a URL showed is
 * the old storefront's rule: the first node of the tree, depth-first, whose `slug` equals the key.
 * **After** is the resolve's answer at the same channel and language — the category, or one 308 to
 * it. Search documents are read from Meilisearch, in each channel's own index.
 */
describe('214 T037 — SC-001/SC-002 fixture: 2 000 categories, 3 channels × 3 languages, before and after the upgrade', () => {
  let h: BackendServerHandle;
  let f: CategoryEmitterFixture;
  let client: Meilisearch;
  const stamp = `t214s-${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const STAMP = stamp.toUpperCase();
  const s = (base: string): string => `${stamp}-${base}`;

  interface FixtureNode {
    id: string;
    parentId: string | null;
    label: string;
    slug: string;
    sortOrder: number;
  }
  const nodes: FixtureNode[] = [];
  const byLabel = new Map<string, FixtureNode>();
  const ours = new Set<string>();
  const node = (label: string): FixtureNode => {
    const found = byLabel.get(label);
    if (!found) throw new Error(`no fixture node ${label}`);
    return found;
  };

  let channels: EmitterChannel[] = [];
  const defaults = new Map<string, string>();
  const facts = (channel: EmitterChannel) => ({ languages: channel.languages, defaultLanguage: defaults.get(channel.code)!, prefixDefaultLanguage: true });
  const scopes = (): Array<[EmitterChannel, string]> => channels.flatMap((channel) => channel.languages.map((language): [EmitterChannel, string] => [channel, language]));
  const scopeName = (channel: EmitterChannel, language: string): string => `${channel.code}/${language}`;

  /** Products, each assigned to one renamed category only. */
  const products = new Map<string, string>();

  // The specials, by label. Everything else keeps its generated slug.
  const NARZEDZIA = `${STAMP}_Narzedzia`; // grammar, topmost renamed; parent of the N3 loser
  const WIERTARKI = s('wiertarki.html'); // grammar
  const LACZNIKI = s('Łódź-ŁĄCZNIKI'); // grammar
  const AKCESORIA = s('akcesoria'); // l2-2-3 keeps it; l2-5-3 (under NARZEDZIA) is renamed
  const DODATKI = s('dodatki'); // l3-3-1-0 keeps it; l3-4-2-0 is renamed
  const CZESCI = s('czesci'); // l2-7-0 and l2-8-0, under siblings of one sort_order: a tie

  /** What each rename must be: label → [old slug, new slug, reason, tie, legacy redirect]. */
  const expectedRenames = (): Map<string, [string, string, string, boolean, boolean]> =>
    new Map([
      ['l1-5', [NARZEDZIA, slugify(NARZEDZIA, { maxLength: 160 }), 'grammar', false, true]],
      ['l2-6-0', [WIERTARKI, slugify(WIERTARKI, { maxLength: 160 }), 'grammar', false, true]],
      ['l3-6-1-0', [LACZNIKI, slugify(LACZNIKI, { maxLength: 160 }), 'grammar', false, true]],
      // N3: the parent's final slug, not the one it had.
      ['l2-5-3', [AKCESORIA, `${slugify(NARZEDZIA, { maxLength: 160 })}-${AKCESORIA}`, 'duplicate', false, false]],
      ['l3-4-2-0', [DODATKI, `${s('l2-4-2')}-${DODATKI}`, 'duplicate', false, false]],
      ['l2-8-0', [CZESCI, `${s('l1-8')}-${CZESCI}`, 'duplicate', true, false]],
    ]);

  function buildFixture(): void {
    const add = (label: string, parent: FixtureNode | null, sortOrder: number): FixtureNode => {
      const created = { id: randomUUID(), parentId: parent === null ? null : parent.id, label, slug: s(label), sortOrder };
      nodes.push(created);
      byLabel.set(label, created);
      ours.add(created.id);
      return created;
    };
    const root = add('root', null, 0);
    // l1-7 and l1-8 share a sort_order: the storefront's order between them was undefined.
    const l1 = Array.from({ length: 20 }, (_, i) => add(`l1-${i}`, root, i === 8 ? 7 : i));
    const l2 = l1.map((parent, i) => Array.from({ length: 9 }, (_, j) => add(`l2-${i}-${j}`, parent, j)));
    l2.forEach((row, i) =>
      row.forEach((parent, j) => {
        for (let m = 0; m < 10; m += 1) if (!(i === 19 && j === 8 && m === 9)) add(`l3-${i}-${j}-${m}`, parent, m);
      }),
    );
    node('l1-5').slug = NARZEDZIA;
    node('l2-6-0').slug = WIERTARKI;
    node('l3-6-1-0').slug = LACZNIKI;
    node('l2-2-3').slug = AKCESORIA;
    node('l2-5-3').slug = AKCESORIA;
    node('l3-3-1-0').slug = DODATKI;
    node('l3-4-2-0').slug = DODATKI;
    node('l2-7-0').slug = CZESCI;
    node('l2-8-0').slug = CZESCI;
  }

  /** The schema the previous migration leaves (its `down()`, less dropping `category_url_keys`). */
  async function atPreviousMigration(): Promise<void> {
    await f.sql(`drop index if exists "categories_slug_live_unique"`);
    await f.sql(`
      create unique index if not exists "categories_parent_slug_unique"
        on "categories" (coalesce("parent_category_id", '00000000-0000-0000-0000-000000000000'::uuid), "slug")
        where "deleted_at" is null`);
  }

  async function restoreGlobalKeyIndex(): Promise<void> {
    await f.sql(`drop index if exists "categories_parent_slug_unique"`);
    await f.sql(`create unique index if not exists "categories_slug_live_unique" on "categories" ("slug") where "deleted_at" is null`);
  }

  async function runUpgrade(): Promise<void> {
    await h.em().fork().transactional(async (em) => {
      const migration = new Migration20261217T205641CatalogCategoryUrlKeys(em.getDriver(), em.config);
      migration.setTransactionContext(em.getTransactionContext()!);
      await migration.up();
      for (const query of migration.getQueries()) await em.getConnection().execute(query as string, [], 'all', em.getTransactionContext());
    });
  }

  interface Emitted {
    /** Category id → the key its tree node links on. */
    tree: Map<string, string>;
    /** Tree nodes in the order the tree lists them, depth-first. */
    order: CategoryNode[];
    menu: string[];
    sitemap: string[];
  }

  async function emitted(channel: EmitterChannel, language: string, sitemap: 'served' | 'fresh' = 'served'): Promise<Emitted> {
    const tree = new Map<string, string>();
    const order: CategoryNode[] = [];
    const walk = (list: readonly CategoryNode[]): void => {
      for (const item of list) {
        if (ours.has(item.id)) {
          tree.set(item.id, item.urlKey);
          order.push(item);
        }
        walk(item.children);
      }
    };
    walk(await f.tree(channel, language));
    const menu = (await f.menuUrls(channel, language)).map((url) => decodeURIComponent(url.replace(/^\/c\//, '')));
    const prefix = categoryPath({ key: 'x', languageCode: language, channel: facts(channel) }).replace(/\/c\/x$/, '');
    const payload = sitemap === 'served' ? await f.servedSitemap(channel) : await f.sitemap(channel);
    const keys = [...payload.matchAll(/<loc>https?:\/\/[^/<]+(\/[^<]*)<\/loc>/g)]
      .map((match) => match[1]!)
      .filter((path) => path.startsWith(`${prefix}/c/`))
      .map((path) => decodeURIComponent(path.slice(`${prefix}/c/`.length)));
    return { tree, order, menu, sitemap: keys };
  }

  /** The category the resolve serves at `key`, following one 308 at most — and never a second hop. */
  async function shownAfter(key: string, channel: EmitterChannel, language: string): Promise<{ id: string; hops: number; answer: CategoryKeyResolution }> {
    const answer = await f.resolve(key, channel, language);
    if (answer.kind === 'category') return { id: answer.categoryId, hops: 0, answer };
    expect(answer.permanent, `${key} at ${scopeName(channel, language)}: ${JSON.stringify(answer)}`).toBe(true);
    const target = await f.resolve(answer.key, channel, answer.languageCode);
    expect(target.kind, `${key} → ${answer.key} at ${scopeName(channel, language)}`).toBe('category');
    return { id: target.kind === 'category' ? target.categoryId : '', hops: 1, answer };
  }

  async function searchSlugs(channel: EmitterChannel, productId: string): Promise<string[] | null> {
    try {
      const doc = await client.index(indexUidFor(channel)).getDocument(productId);
      return (doc as { categorySlugs: string[] }).categorySlugs;
    } catch {
      return null;
    }
  }

  /** The document's `categorySlugs` once they equal `wanted`, or what they are after 30 s. */
  async function searchSlugsSettled(channel: EmitterChannel, productId: string, wanted: string[]): Promise<string[] | null> {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const slugs = await searchSlugs(channel, productId);
      if (JSON.stringify(slugs) === JSON.stringify(wanted) || Date.now() > deadline) return slugs;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  const before = new Map<string, Emitted>();

  /**
   * The recorded spellings (raw or encoded) found in what the emitters give at (C, L): the tree, a
   * freshly generated sitemap, and the canonical, alternates and `x-default` of the renamed
   * categories and their neighbours. After the announce job the served sitemap and the menu count
   * too; before it they are the caches built before the upgrade, which the announcement drops.
   */
  async function recordedSpellingsEmitted(channel: EmitterChannel, language: string, phase: 'before-announce' | 'after-announce'): Promise<string[]> {
    const spellings = [NARZEDZIA, WIERTARKI, LACZNIKI].flatMap((spelling) => [spelling.toLowerCase(), encodeURIComponent(spelling).toLowerCase()]);
    const watched = [...expectedRenames().keys(), 'l1-6', 'l2-6-1', 'l2-5-3'].map((label) => node(label));
    const fresh = await emitted(channel, language, 'fresh');
    const texts = [...fresh.tree.values(), ...fresh.sitemap];
    if (phase === 'after-announce') {
      const served = await emitted(channel, language);
      texts.push(...served.menu, ...served.sitemap);
    }
    for (const n of watched) {
      const answer = await f.resolve(n.slug, channel, language);
      expect(answer.kind, `${n.label} at ${scopeName(channel, language)}`).toBe('category');
      if (answer.kind === 'category') texts.push(answer.paths.canonical, answer.paths.xDefault, ...answer.paths.alternates.map((a) => a.path));
    }
    const text = texts.join('\n').toLowerCase();
    return spellings.filter((spelling) => text.includes(spelling));
  }

  const dictionaryCache = (): { invalidateAll: () => Promise<void> } =>
    (h.container.cradle as unknown as { dictionaryCache: { invalidateAll: () => Promise<void> } }).dictionaryCache;

  beforeAll(async () => {
    process.env['MEILISEARCH_URL'] = meilisearchHost;
    process.env['MEILISEARCH_API_KEY'] = meilisearchKey;
    h = await setupBackendServer();
    f = new CategoryEmitterFixture(h, stamp);
    client = new Meilisearch({ host: meilisearchHost, apiKey: meilisearchKey });
    // The harness seeds two dictionary languages; the fixture's third is added here, and every
    // booting file resets the table.
    await f.sql(
      `insert into "languages" ("code", "label", "is_default", "is_active", "sort_order", "created_at", "updated_at")
       values ('de-DE', 'Deutsch', false, true, 2, now(), now()) on conflict do nothing`,
    );
    await dictionaryCache().invalidateAll();
    const languages: Array<[string, string[]]> = [
      ['a', ['pl-PL', 'en-US', 'de-DE']],
      ['b', ['en-US', 'pl-PL', 'de-DE']],
      ['c', ['de-DE', 'en-US', 'pl-PL']],
    ];
    for (const [label, list] of languages) {
      const channel = await f.channel(label, list, list[0]!);
      defaults.set(channel.code, list[0]!);
    }
    channels = [...f.channels];

    buildFixture();
    expect(nodes).toHaveLength(2000);
    await atPreviousMigration();
    await f.sql(
      `insert into "categories" ("id", "parent_category_id", "name", "slug", "sort_order", "is_active", "deleted_at", "custom_field_values", "created_at", "updated_at")
       select r."id", r."parent", r."name", r."slug", r."sort", true, null, '{}'::jsonb, r."at", r."at"
         from jsonb_to_recordset(?::jsonb) as r("id" uuid, "parent" uuid, "name" jsonb, "slug" text, "sort" int, "at" timestamptz)`,
      [
        JSON.stringify(
          nodes.map((n, index) => ({
            id: n.id,
            parent: n.parentId,
            name: { 'pl-PL': `${n.label} PL`, 'en-US': `${n.label} EN`, 'de-DE': `${n.label} DE` },
            slug: n.slug,
            sort: n.sortOrder,
            // Monotonic creation times, in insertion order: the planner's second tie-breaker.
            at: new Date(Date.UTC(2026, 0, 1, 0, 0, 0, index)).toISOString(),
          })),
        ),
      ],
    );
    for (const channel of channels) {
      await f.sql(
        `insert into "sales_channel_categories" ("sales_channel_id", "category_id")
         select ?::uuid, value::uuid from jsonb_array_elements_text(?::jsonb)`,
        [channel.id, JSON.stringify(nodes.map((n) => n.id))],
      );
    }
    for (const label of ['l2-5-3', 'l3-4-2-0', 'l2-6-0', 'l3-6-1-0']) {
      const productId = randomUUID();
      await f.sql(
        `insert into "products" ("id", "sku", "slug", "type", "status", "name", "description", "visibility", "allowed_organization_ids", "created_at", "updated_at")
         values (?, ?, ?, 'simple', 'active', '{"en-US":"T214 product"}'::jsonb, null, 'public', '[]'::jsonb, now(), now())`,
        [productId, `${STAMP}-${label}`, s(`product-${label}`)],
      );
      for (const channel of channels) {
        await f.sql(`insert into "sales_channel_products" ("sales_channel_id", "product_id") values (?, ?)`, [channel.id, productId]);
      }
      await f.sql(`insert into "product_categories" ("product_id", "category_id") values (?, ?)`, [productId, node(label).id]);
      products.set(label, productId);
    }
    for (const channel of channels) await f.menu(channel, node('root').id);

    // The search documents before the upgrade, written the way every product event writes them.
    const cradle = h.container.cradle as unknown as Record<string, unknown>;
    const sync = cradle['searchIndexSync'] as { mark: (ids: readonly string[]) => Promise<void> };
    await sync.mark([...products.values()]);
    for (const channel of channels) {
      for (const [label, productId] of products) {
        expect(await searchSlugsSettled(channel, productId, [node(label).slug]), `${label} in ${channel.code}`).toEqual([node(label).slug]);
      }
    }
    // Spec 213 — a compile that changes a channel's redirect map marks every sitemap stale. The
    // fixture's writes queue compiles; settle each map now, so a queued compile changes nothing
    // and the staleness the tests below read is the upgrade's alone.
    const compiler = cradle['urlRedirectCompileService'] as { compile(channelId: string): Promise<unknown> } | undefined;
    for (const channel of channels) await compiler?.compile(channel.id);
  }, 300_000);

  afterAll(async () => {
    if (!h) return;
    for (const productId of products.values()) {
      await f.sql(`delete from "product_categories" where "product_id" = ?`, [productId]);
      await f.sql(`delete from "sales_channel_products" where "product_id" = ?`, [productId]);
      await f.sql(`delete from "products" where "id" = ?`, [productId]);
    }
    // Leaves first: the parent foreign key restricts.
    const ids = JSON.stringify(nodes.map((n) => n.id));
    await f.sql(`delete from "category_upgrade_slug_renames" where "category_id" in (select value::uuid from jsonb_array_elements_text(?::jsonb))`, [ids]);
    for (const level of ['l3-', 'l2-', 'l1-', 'root']) {
      const levelIds = JSON.stringify(nodes.filter((n) => n.label.startsWith(level)).map((n) => n.id));
      await f.sql(`delete from "categories" where "id" in (select value::uuid from jsonb_array_elements_text(?::jsonb))`, [levelIds]);
    }
    await f.cleanup();
    await f.sql(`delete from "languages" where "code" = 'de-DE'`);
    await dictionaryCache().invalidateAll();
    await restoreGlobalKeyIndex();
    for (const channel of channels) await client.deleteIndex(indexUidFor(channel)).catch(() => undefined);
    await teardownBackendServer(h);
  }, 300_000);

  it('before the upgrade: every emitter lists the 2 000 categories on their slugs, in every channel and language', async () => {
    for (const [channel, language] of scopes()) {
      const read = await emitted(channel, language, 'fresh');
      before.set(scopeName(channel, language), read);
      const slugs = nodes.map((n) => n.slug).sort();
      expect([...read.tree.keys()].sort(), scopeName(channel, language)).toEqual(nodes.map((n) => n.id).sort());
      expect([...read.tree.values()].sort()).toEqual(slugs);
      expect([...read.menu].sort()).toEqual(nodes.filter((n) => n.label !== 'root').map((n) => n.slug).sort());
      expect([...read.sitemap].sort()).toEqual(slugs);
      expect(await h.redis.exists(MegamenuCache.composeKey(channel.code, language)), scopeName(channel, language)).toBe(1);
    }
    for (const channel of channels) expect(await f.sitemapGeneratedAt(channel), channel.code).toBeGreaterThan(0);
  }, 300_000);

  it('the upgrade records exactly the fixture\'s renames, the tie flagged, and the announcement reaches search, menus and sitemaps (S2)', async () => {
    expect(before.size).toBe(9);
    await runUpgrade();

    const rows = await f.sql<Array<{ category_id: string; old_slug: string; new_slug: string; reason: string; tie: boolean; legacy_redirect: boolean; announced_at: unknown }>>(
      `select "category_id", "old_slug", "new_slug", "reason", "tie", "legacy_redirect", "announced_at" from "category_upgrade_slug_renames"
        where "category_id" in (select value::uuid from jsonb_array_elements_text(?::jsonb))`,
      [JSON.stringify(nodes.map((n) => n.id))],
    );
    const expected = expectedRenames();
    expect(
      rows.map((row) => [nodes.find((n) => n.id === row.category_id)!.label, [row.old_slug, row.new_slug, row.reason, row.tie, row.legacy_redirect]]).sort(),
    ).toEqual([...expected.entries()].sort());
    expect(rows.every((row) => row.announced_at === null)).toBe(true);
    // SC-001's list of excluded ties: 100 % of tie-decided renames are flagged, and only those.
    expect(rows.filter((row) => row.tie).map((row) => row.category_id)).toEqual([node('l2-8-0').id]);
    for (const [label, [, newSlug]] of expected) node(label).slug = newSlug;

    // Ruling OQ-5 condition 4, before the announce job: nothing composed after the upgrade carries a
    // recorded spelling. Generating the sitemaps here also re-stamps them, so the stale mark below is
    // the announcement's.
    for (const [channel, language] of scopes()) {
      expect(await recordedSpellingsEmitted(channel, language, 'before-announce'), scopeName(channel, language)).toEqual([]);
    }
    for (const channel of channels) expect(await f.sitemapGeneratedAt(channel), channel.code).toBeGreaterThan(0);

    const announced: Array<[string, string]> = [];
    const offs = ['category.updated.v1', 'category.url_keys.updated.v1'].map((name) =>
      h.eventBus.on(name as never, (payload: unknown) => {
        announced.push([name, (payload as { categoryId: string }).categoryId]);
      }),
    );
    try {
      await new CategoryUpgradeAnnouncer({ emFactory: () => h.em().fork(), eventBus: h.eventBus, batch: (fn) => fn() }).run();
      await expect.poll(() => announced.filter(([, id]) => ours.has(id)).length).toBe(6);
    } finally {
      for (const off of offs) off();
    }
    // The topmost renamed categories are announced as updated; the one under a renamed parent
    // (N3) gets the URL-keys event, and search reaches it through its parent's subtree.
    expect(announced.filter(([, id]) => ours.has(id)).sort()).toEqual(
      [
        ...['l1-5', 'l2-6-0', 'l3-6-1-0', 'l3-4-2-0', 'l2-8-0'].map((label): [string, string] => ['category.updated.v1', node(label).id]),
        ['category.url_keys.updated.v1', node('l2-5-3').id] as [string, string],
      ].sort(),
    );

    // Seo: every channel's cached sitemap is marked stale.
    for (const channel of channels) await expect.poll(() => f.sitemapGeneratedAt(channel)).toBe(0);
    // Megamenu: every channel's cached menu is gone from Redis.
    for (const [channel, language] of scopes()) {
      await expect.poll(async () => h.redis.exists(MegamenuCache.composeKey(channel.code, language))).toBe(0);
    }
    // Search: the renamed categories' products carry the new slugs in every channel's index.
    for (const channel of channels) {
      for (const [label, productId] of products) {
        expect(await searchSlugsSettled(channel, productId, [node(label).slug]), `${label} in ${channel.code}`).toEqual([node(label).slug]);
      }
    }
  }, 300_000);

  it('SC-001: every URL emitted before the upgrade shows the same category after it — directly, or through one 308 for a respelled slug; ties listed, not compared', async () => {
    const renamed = expectedRenames();
    const newSlugs = [...renamed.values()].map(([, newSlug]) => newSlug).sort();
    const respelled = [...renamed.values()].filter(([, , reason]) => reason !== 'duplicate').map(([oldSlug]) => oldSlug).sort();
    const specials = new Set([NARZEDZIA, WIERTARKI, LACZNIKI, AKCESORIA, DODATKI, ...newSlugs]);

    for (const [channel, language] of scopes()) {
      const name = scopeName(channel, language);
      const was = before.get(name)!;
      // The menu and the sitemap are stale after the announcement, so these are rebuilt ones.
      const now = await emitted(channel, language);
      const beforeKeys = new Set(was.tree.values());
      const afterKeys = new Set(now.tree.values());

      // The three emitters name the same categories, each URL once.
      expect(afterKeys.size, name).toBe(2000);
      expect([...now.sitemap].sort(), name).toEqual([...afterKeys].sort());
      expect([...now.menu].sort(), name).toEqual([...now.tree.entries()].filter(([id]) => id !== node('root').id).map(([, key]) => key).sort());

      // The only URLs that differ: the renamed duplicates' and the respelled slugs' new ones; the
      // only URLs gone: the respelled slugs' old ones.
      expect([...afterKeys].filter((key) => !beforeKeys.has(key)).sort(), name).toEqual(newSlugs);
      expect([...beforeKeys].filter((key) => !afterKeys.has(key)).sort(), name).toEqual(respelled);
      for (const n of nodes) expect(now.tree.get(n.id), `${n.label} at ${name}`).toBe(n.slug);

      // What a URL showed before: the first node of the tree, depth-first, with that slug.
      const shownBefore = new Map<string, string>();
      for (const item of was.order) if (!shownBefore.has(item.slug)) shownBefore.set(item.slug, item.id);
      // Every URL at each channel's default language; the URLs the upgrade touched in every language.
      const keys = language === defaults.get(channel.code) ? [...beforeKeys] : [...beforeKeys].filter((key) => specials.has(key));
      for (const key of keys) {
        if (key === CZESCI) continue; // a tie: excluded from SC-001 and listed by the previous case
        const shown = await shownAfter(key, channel, language);
        expect(shown.id, `${key} at ${name}`).toBe(shownBefore.get(key));
        expect(shown.hops, `${key} at ${name}`).toBe(respelled.includes(key) ? 1 : 0);
      }
      // Both holders of the tie are reachable, each on its own URL.
      expect((await shownAfter(CZESCI, channel, language)).id).toBe(node('l2-7-0').id);
      expect((await shownAfter(node('l2-8-0').slug, channel, language)).id).toBe(node('l2-8-0').id);
    }
  }, 600_000);

  it('no recorded old spelling is in a sitemap, a canonical, an alternate or x-default after the announce job (ruling OQ-5 condition 4)', async () => {
    for (const [channel, language] of scopes()) {
      expect(await recordedSpellingsEmitted(channel, language, 'after-announce'), scopeName(channel, language)).toEqual([]);
    }
  }, 300_000);

  it('SC-002: with narrower keys on 30 % of the categories, 100 % of the URLs every emitter gives use the effective key', async () => {
    const [a, b, c] = channels as [EmitterChannel, EmitterChannel, EmitterChannel];
    /** (channel, language) → category id → the narrower key written there; `''` = the channel's key. */
    const oracle = new Map<string, string>();
    const at = (channelId: string, language: string | null, categoryId: string): string => `${channelId}|${language ?? ''}|${categoryId}`;
    const narrowed = nodes.filter((_, index) => index % 10 < 3);
    expect(narrowed).toHaveLength(600);
    for (const [index, n] of narrowed.entries()) {
      const writes =
        index % 3 === 0
          ? [{ channelId: a.id, key: `${n.slug}-a` }]
          : index % 3 === 1
            ? [{ channelId: b.id, languageCode: 'en-US', key: `${n.slug}-b-en` }]
            : [
                { channelId: c.id, key: `${n.slug}-c` },
                { channelId: c.id, languageCode: 'pl-PL', key: `${n.slug}-c-pl` },
              ];
      await f.patch(n.id, { channelUrlKeys: writes });
      for (const write of writes) oracle.set(at(write.channelId, 'languageCode' in write ? write.languageCode : null, n.id), write.key);
    }
    const effective = (channel: EmitterChannel, language: string, n: FixtureNode): string =>
      oracle.get(at(channel.id, language, n.id)) ?? oracle.get(at(channel.id, null, n.id)) ?? n.slug;

    let urls = 0;
    for (const [channel, language] of scopes()) {
      const name = scopeName(channel, language);
      const now = await emitted(channel, language);
      const expected = nodes.map((n) => effective(channel, language, n)).sort();
      for (const n of nodes) expect(now.tree.get(n.id), `${n.label} at ${name}`).toBe(effective(channel, language, n));
      expect([...now.sitemap].sort(), name).toEqual(expected);
      expect([...now.menu].sort(), name).toEqual(nodes.filter((n) => n.label !== 'root').map((n) => effective(channel, language, n)).sort());
      urls += now.tree.size + now.sitemap.length + now.menu.length;
    }
    expect(urls).toBe(9 * (2000 + 2000 + 1999));

    // Each narrowed category's page head where its key is narrower: served, canonical, alternates and
    // x-default on the effective keys.
    for (const [index, n] of narrowed.entries()) {
      const where: Array<[EmitterChannel, string]> =
        index % 3 === 0 ? a.languages.map((l): [EmitterChannel, string] => [a, l]) : index % 3 === 1 ? [[b, 'en-US']] : c.languages.map((l): [EmitterChannel, string] => [c, l]);
      for (const [channel, language] of where) {
        const answer = await f.resolve(effective(channel, language, n), channel, language);
        expect(answer, `${n.label} at ${scopeName(channel, language)}`).toMatchObject({ kind: 'category', categoryId: n.id });
        if (answer.kind !== 'category') continue;
        const path = (l: string): string => categoryPath({ key: effective(channel, l, n), languageCode: l, channel: facts(channel) });
        expect(answer.paths.canonical).toBe(path(language));
        expect([...answer.paths.alternates].sort((x, y) => x.languageCode.localeCompare(y.languageCode))).toEqual(
          [...channel.languages].sort().map((l) => ({ languageCode: l, path: path(l) })),
        );
        expect(answer.paths.xDefault).toBe(categoryLogicalPath(effective(channel, defaults.get(channel.code)!, n)));
      }
    }
  }, 600_000);
});
