import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addressClassKey, type UrlAddressSource } from '@endora-commerce/contracts';
import { productsAtPaths } from '../../../../packages/modules/catalog/src/backend/services/url-address-sources.js';
import { UrlKeyResolutionService } from '../../../../packages/modules/catalog/src/backend/services/url-key-resolution.service.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T035 — catalog's `product` and `category` address sources, as
 * registered in `urlAddressSourceRegistry` by catalog's contribution hook, over the database
 * (`contracts/events-and-ports.md` §3).
 *
 * Product: addresses and visibility per channel, the visitor's own reachability, live and former
 * keys, SKU resolution, deleted products and the former keys it keeps.
 *
 * Category (T041b; spec 214 §7.2, §7.4, §7.5, `contracts/ports-and-events.md` §4): a thin adapter
 * over 214's `categoryStorefrontPaths` / `classifyCategoryPaths` — an address on **every** sales
 * channel where those answer the category, whether or not it has a `sales_channel_categories` row
 * there; always `public`; an unreachable category (inactive, under an inactive parent, deleted)
 * absent; every current key at (channel, language) — effective, Channel or Global — `live`, never
 * `former`; `resolveKeys` by slug path and by a bare Global key; no former addresses.
 */

const ORG = randomUUID();
const CATEGORY_EVENTS = ['category.updated.v1', 'category.url_keys.updated.v1', 'category.created.v1', 'category.deleted.v1'];
const OTHER_ORG = randomUUID();

describe('catalog product address source (213 T035)', () => {
  let h: BackendServerHandle;
  let source: UrlAddressSource;
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const channelY = randomUUID();
  const ids = { pub: randomUUID(), restricted: randomUUID(), out: randomUUID(), deleted: randomUUID(), keyed: randomUUID() };
  const slug = (name: string) => `${name}-${tag}`;
  const sku = (name: string) => `URS-${name}-${tag}`.toUpperCase();
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const id of [channelX, channelY]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"213 sources"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [id, `urs-${id.slice(0, 8)}`],
      );
    }
    const product = async (id: string, name: string, extra: { visibility?: string; allowed?: string[]; deleted?: boolean } = {}) => {
      await sql(
        `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, deleted_at, created_at, updated_at)
         values (?, ?, ?, 'simple', 'active', 'Source product', null, ?, ?::jsonb, ?, now(), now())`,
        [id, sku(name), slug(name), extra.visibility ?? 'public', JSON.stringify(extra.allowed ?? []), extra.deleted === true ? new Date() : null],
      );
    };
    await product(ids.pub, 'pub');
    await product(ids.restricted, 'restricted', { visibility: 'organization_restricted', allowed: [ORG] });
    await product(ids.out, 'out');
    await product(ids.deleted, 'deleted', { deleted: true });
    await product(ids.keyed, 'keyed');
    for (const id of [ids.pub, ids.restricted, ids.deleted, ids.keyed]) {
      await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channelX, id]);
    }
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channelY, ids.out]);
    await sql(
      `insert into product_url_keys (id, product_id, sales_channel_id, language_code, key, created_at, updated_at)
       values (?, ?, ?, 'pl-PL', ?, now(), now())`,
      [randomUUID(), ids.keyed, channelX, slug('klucz')],
    );
    await sql(
      `insert into product_url_redirects (id, product_id, sales_channel_id, language_code, key, created_at)
       values (?, ?, ?, 'en-US', ?, now())`,
      [randomUUID(), ids.keyed, channelX, slug('old-key')],
    );
    const registry = h.container.resolve<{ lookup(type: string): { source: UrlAddressSource; contributorModuleId: string } | null }>(
      'urlAddressSourceRegistry',
    );
    const entry = registry.lookup('product');
    expect(entry?.contributorModuleId).toBe('catalog');
    source = entry!.source;
  });

  afterAll(async () => {
    if (h) {
      const all = Object.values(ids);
      const list = all.map(() => '?').join(',');
      await sql(`delete from product_url_redirects where product_id in (${list})`, all);
      await sql(`delete from product_url_keys where product_id in (${list})`, all);
      await sql(`delete from sales_channel_products where product_id in (${list})`, all);
      await sql(`delete from products where id in (${list})`, all);
      await sql(`delete from sales_channels where id in (?, ?)`, [channelX, channelY]);
      await teardownBackendServer(h);
    }
  });

  it('declares itself: no move tracking, the product change events', () => {
    expect(source.tracksMoves).toBe(false);
    expect(source.changeEvents).toEqual(expect.arrayContaining(['product.created.v1', 'product.updated.v1', 'product.archived.v1', 'product.deleted.v1']));
  });

  it('answers public paths for anonymous products, restricted paths for audience-restricted ones, nothing off the channel', async () => {
    const answer = await source.compileAddresses(channelX, Object.values(ids));
    expect(answer.get(ids.pub)).toEqual({
      visibility: 'public',
      paths: new Map([
        ['en-US', `/p/${slug('pub')}`],
        ['pl-PL', `/p/${slug('pub')}`],
      ]),
    });
    expect(answer.get(ids.restricted)?.visibility).toBe('restricted');
    expect(answer.get(ids.restricted)?.paths.get('en-US')).toBe(`/p/${slug('restricted')}`);
    expect(answer.get(ids.keyed)?.paths.get('pl-PL')).toBe(`/p/${slug('klucz')}`);
    expect(answer.has(ids.out)).toBe(false);
    expect(answer.has(ids.deleted)).toBe(false);
    expect((await source.compileAddresses(channelY, [ids.out])).get(ids.out)?.visibility).toBe('public');
  });

  it('answers the visitor-dependent address through the product page reachability rule', async () => {
    const buyer = { salesChannelId: channelX, customerAccountId: randomUUID(), organizationId: ORG };
    const outsider = { salesChannelId: channelX, customerAccountId: randomUUID(), organizationId: OTHER_ORG };
    const anonymous = { salesChannelId: channelX, customerAccountId: null, organizationId: null };
    expect(await source.visibleAddress(buyer, ids.restricted, 'en-US')).toBe(`/p/${slug('restricted')}`);
    expect(await source.visibleAddress(outsider, ids.restricted, 'en-US')).toBeNull();
    expect(await source.visibleAddress(anonymous, ids.restricted, 'en-US')).toBeNull();
    expect(await source.visibleAddress(anonymous, ids.pub, 'pl-PL')).toBe(`/p/${slug('pub')}`);
    expect(await source.visibleAddress(buyer, ids.keyed, 'pl-PL')).toBe(`/p/${slug('klucz')}`);
    expect(await source.visibleAddress(buyer, ids.out, 'en-US')).toBeNull();
    expect(await source.visibleAddress(buyer, ids.deleted, 'en-US')).toBeNull();
    expect(await source.visibleAddress(buyer, ids.pub, 'de-DE')).toBeNull();
  });

  it('classifies current keys as live and kept former keys as former', async () => {
    const items = [
      { languageCode: 'en-US', logicalPath: `/p/${slug('pub')}` },
      { languageCode: 'pl-PL', logicalPath: `/p/${slug('klucz')}` },
      { languageCode: 'en-US', logicalPath: `/p/${slug('klucz')}` },
      { languageCode: 'en-US', logicalPath: `/p/${slug('old-key')}` },
      { languageCode: 'en-US', logicalPath: `/p/${slug('unknown')}` },
      { languageCode: 'en-US', logicalPath: `/c/${slug('pub')}` },
      { languageCode: 'en-US', logicalPath: `/p/${slug('out')}` },
    ];
    const classes = await source.classifyPaths(channelX, items);
    expect(classes.get(addressClassKey('en-US', `/p/${slug('pub')}`))).toBe('live');
    expect(classes.get(addressClassKey('pl-PL', `/p/${slug('klucz')}`))).toBe('live');
    expect(classes.has(addressClassKey('en-US', `/p/${slug('klucz')}`))).toBe(false);
    expect(classes.get(addressClassKey('en-US', `/p/${slug('old-key')}`))).toBe('former');
    expect(classes.has(addressClassKey('en-US', `/p/${slug('unknown')}`))).toBe(false);
    expect(classes.has(addressClassKey('en-US', `/c/${slug('pub')}`))).toBe(false);
    expect(classes.has(addressClassKey('en-US', `/p/${slug('out')}`))).toBe(false);
    expect(classes.size).toBe(3);
    // The entity behind a former key, for the pairs that are one (issue #3219); redirected while SEO is on.
    expect(await source.formerKeyTargets!(channelX, items)).toEqual(new Map([[addressClassKey('en-US', `/p/${slug('old-key')}`), ids.keyed]]));
    expect(source.redirectsFormerKeys!()).toBe(true);
  });

  it('resolves SKUs to ids and tells which ids an administrator may see', async () => {
    const system = { adminUserId: null };
    const resolved = await source.resolveKeys([sku('pub'), sku('restricted'), sku('deleted'), 'NO-SUCH-SKU'], system);
    expect(resolved).toEqual(new Map([[sku('pub'), ids.pub], [sku('restricted'), ids.restricted]]));
    const visible = await source.visibleToAdmin([ids.pub, ids.restricted, randomUUID()], system);
    expect(visible).toEqual(new Set([ids.pub, ids.restricted]));
  });

  it('answers deleted and unknown ids as missing', async () => {
    const unknown = randomUUID();
    expect(await source.missing([ids.pub, ids.deleted, unknown, ids.out])).toEqual(new Set([ids.deleted, unknown]));
  });

  it('pages the former keys it keeps', async () => {
    const page = await source.formerAddresses(channelX, null, 100);
    expect(page.items).toContainEqual({
      entityType: 'product',
      entityId: ids.keyed,
      salesChannelId: channelX,
      languageCode: 'en-US',
      logicalPath: `/p/${slug('old-key')}`,
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect((await source.formerAddresses(channelY, null, 100)).items.some((item) => item.entityId === ids.keyed)).toBe(false);
    const first = await source.formerAddresses(null, null, 1);
    expect(first.items).toHaveLength(1);
  });
});

describe('two products at one address (issue #3268)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = randomUUID();
  const facts = { id: channel, languages: ['en-US', 'pl-PL'] };
  const sql = <T = unknown>(text: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(text, params);
  const products: string[] = [];
  const product = async (slug: string, member = true) => {
    const id = randomUUID();
    products.push(id);
    await sql(
      `insert into products (id, sku, slug, type, status, name, visibility, allowed_organization_ids, created_at, updated_at)
       values (?, ?, ?, 'simple', 'active', 'Two holders', 'public', '[]'::jsonb, now(), now())`,
      [id, `TWO-${slug}`, slug],
    );
    if (member) await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel, id]);
    return id;
  };
  const key = (productId: string, text: string, languageCode: string | null) =>
    sql(`insert into product_url_keys (id, product_id, sales_channel_id, language_code, key, created_at, updated_at) values (?, ?, ?, ?, ?, now(), now())`, [
      randomUUID(),
      productId,
      channel,
      languageCode,
      text,
    ]);
  /** The product the storefront's own lookup opens: reachable when it is on the channel. */
  const opened = async (text: string, languageCode: string): Promise<string | null> => {
    const service = new UrlKeyResolutionService(
      () => h.em(),
      {
        async assertReachable(found) {
          const rows = await sql(`select 1 from sales_channel_products where sales_channel_id = ? and product_id = ?`, [channel, found.id]);
          if (rows.length === 0) throw new Error('not on the channel');
        },
      },
      () => false,
    );
    const ctx = { resolvedChannel: { ...facts, code: `two-${tag}`, defaultLanguage: 'en-US', prefixDefaultLanguage: true }, preferredLanguage: languageCode };
    const answer = await service.resolve(text, ctx as never).catch(() => null);
    return answer !== null && answer.kind === 'product' ? answer.productId : null;
  };
  const listed = async (text: string, languageCode: string) =>
    (await productsAtPaths(h.em(), facts, [{ languageCode, logicalPath: `/p/${text}` }])).get(addressClassKey(languageCode, `/p/${text}`))?.entityId ?? null;

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"3268"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel, `two-${tag}`],
    );
  });

  afterAll(async () => {
    if (!h) return;
    for (const table of ['product_url_keys', 'sales_channel_products']) await sql(`delete from ${table} where product_id = any(?::uuid[])`, [`{${products.join(',')}}`]);
    await sql(`delete from products where id = any(?::uuid[])`, [`{${products.join(',')}}`]);
    await sql(`delete from sales_channels where id = ?`, [channel]);
    await teardownBackendServer(h);
  });

  it('answers the product the storefront opens, whichever was created first', async () => {
    // Several pairs in both orders: without a rule the answer follows the order of the rows.
    for (let i = 0; i < 6; i += 1) {
      const text = `two-${i}-${tag}`;
      let holder: string;
      if (i % 2 === 0) {
        holder = await product(`own-${i}-${tag}`);
        await key(holder, text, null);
        await product(text);
      } else {
        await product(text);
        holder = await product(`own-${i}-${tag}`);
        await key(holder, text, null);
      }
      for (const languageCode of facts.languages) {
        expect(await opened(text, languageCode)).toBe(holder);
        expect(await listed(text, languageCode)).toBe(holder);
      }
    }
  });

  it('follows the language: a key of one language leaves the other to the product with that Global key', async () => {
    const text = `lang-${tag}`;
    const bySlug = await product(text);
    const byKey = await product(`lang-own-${tag}`);
    await key(byKey, text, 'pl-PL');
    expect([await opened(text, 'pl-PL'), await opened(text, 'en-US')]).toEqual([byKey, bySlug]);
    expect([await listed(text, 'pl-PL'), await listed(text, 'en-US')]).toEqual([byKey, bySlug]);
  });

  it('opens the product of the channel where one outside it has the key set there', async () => {
    const text = `away-${tag}`;
    const onChannel = await product(text);
    await key(await product(`away-own-${tag}`, false), text, null);
    expect(await opened(text, 'en-US')).toBe(onChannel);
    expect(await listed(text, 'en-US')).toBe(onChannel);
  });

  it('has a documented query that lists these pairs and no other', async () => {
    const page = readFileSync(new URL('../../../../packages/modules/catalog/docs/catalog/url-keys-and-redirects.md', import.meta.url), 'utf8');
    const query = /## Two products at one address[^]*?```sql\n([^]*?)```/.exec(page)![1]!;
    // A key every language of its product overrides is no address, so the other product is the only holder.
    const covered = await product(`covered-own-${tag}`);
    await key(covered, `covered-${tag}`, null);
    for (const languageCode of facts.languages) await key(covered, `covered-${languageCode.slice(0, 2)}-${tag}`, languageCode);
    await product(`covered-${tag}`);
    // A product with a key of its own on the channel does not use its Global key there.
    const moved = await product(`moved-${tag}`);
    await key(moved, `moved-own-${tag}`, null);
    await key(await product(`moved-other-${tag}`), `moved-${tag}`, null);

    const rows = (await sql<{ channel: string; key: string; opens_sku: string; hidden_sku: string; language_of_the_key: string | null }>(query)).filter(
      (row) => row.channel === `two-${tag}`,
    );
    expect(rows.map((row) => row.key).sort()).toEqual([...Array.from({ length: 6 }, (_, i) => `two-${i}-${tag}`), `lang-${tag}`].sort());
    expect(rows.find((row) => row.key === `lang-${tag}`)).toMatchObject({ opens_sku: `TWO-lang-own-${tag}`, hidden_sku: `TWO-lang-${tag}`, language_of_the_key: 'pl-PL' });
  });
});

describe('catalog category address source (213 T035, T041b)', () => {
  let h: BackendServerHandle;
  let source: UrlAddressSource;
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const channelY = randomUUID();
  const ids = { root: randomUUID(), child: randomUUID(), off: randomUUID(), underOff: randomUUID(), gone: randomUUID(), keyed: randomUUID() };
  const slug = (name: string) => `ucs-${name}-${tag}`;
  const path = (name: string) => `/c/${slug(name)}`;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const system = { adminUserId: null };

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const id of [channelX, channelY]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"213 category source"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [id, `ucs-${id.slice(0, 8)}`],
      );
    }
    const category = async (id: string, name: string, extra: { parent?: string; active?: boolean; deleted?: boolean } = {}) => {
      await sql(
        `insert into categories (id, parent_category_id, name, slug, sort_order, is_active, custom_field_values, deleted_at, created_at, updated_at)
         values (?, ?, ?::jsonb, ?, 0, ?, '{}'::jsonb, ?, now(), now())`,
        [id, extra.parent ?? null, JSON.stringify({ 'en-US': `Category ${name}` }), slug(name), extra.active ?? true, extra.deleted === true ? new Date() : null],
      );
    };
    await category(ids.root, 'root');
    await category(ids.child, 'child', { parent: ids.root });
    await category(ids.off, 'off', { active: false });
    await category(ids.underOff, 'under-off', { parent: ids.off });
    await category(ids.gone, 'gone', { deleted: true });
    await category(ids.keyed, 'keyed');
    // A Channel × language key on X (pl-PL), a Channel key on Y; no `sales_channel_categories` row anywhere.
    await sql(
      `insert into category_url_keys (id, category_id, sales_channel_id, language_code, key, created_at, updated_at)
       values (?, ?, ?, 'pl-PL', ?, now(), now()), (?, ?, ?, null, ?, now(), now())`,
      [randomUUID(), ids.keyed, channelX, slug('klucz'), randomUUID(), ids.keyed, channelY, slug('channel')],
    );
    const registry = h.container.resolve<{ lookup(type: string): { source: UrlAddressSource; contributorModuleId: string } | null }>(
      'urlAddressSourceRegistry',
    );
    const entry = registry.lookup('category');
    expect(entry?.contributorModuleId).toBe('catalog');
    source = entry!.source;
  });

  afterAll(async () => {
    if (h) {
      const all = Object.values(ids);
      const list = all.map(() => '?').join(',');
      await sql(`delete from category_url_keys where category_id in (${list})`, all);
      await sql(`update categories set parent_category_id = null where id in (${list})`, all);
      await sql(`delete from categories where id in (${list})`, all);
      await sql(`delete from sales_channels where id in (?, ?)`, [channelX, channelY]);
      await teardownBackendServer(h);
    }
  });

  it('declares itself: it tracks moves, the category change events and category memberships, the category each event names', () => {
    expect(source.tracksMoves).toBe(true);
    expect([...source.changeEvents].sort()).toEqual([...CATEGORY_EVENTS, 'sales_channels.membership_changed'].sort());
    expect(source.changedIds).toBeTypeOf('function');
    const changedIds = source.changedIds!.bind(source);
    for (const event of CATEGORY_EVENTS.filter((name) => name !== 'category.deleted.v1')) {
      expect(changedIds(event, { eventId: randomUUID(), categoryId: ids.root })).toEqual([ids.root]);
    }
    // A deletion can remove a channel's last assigned category, which changes what the channel shows
    // (issue #2680, T041c): every category.
    expect(changedIds('category.deleted.v1', { eventId: randomUUID(), categoryId: ids.root })).toBe('*');
    // A payload that names no category: every category.
    expect(changedIds('category.updated.v1', { eventId: randomUUID() })).toBe('*');
    expect(changedIds('category.updated.v1', null)).toBe('*');
  });

  it('answers public paths on every channel for reachable categories, membership or not, and nothing for unreachable ones', async () => {
    const onX = await source.compileAddresses(channelX, Object.values(ids));
    expect(onX.get(ids.root)).toEqual({
      visibility: 'public',
      paths: new Map([
        ['en-US', path('root')],
        ['pl-PL', path('root')],
      ]),
    });
    expect(onX.get(ids.child)?.paths.get('en-US')).toBe(path('child'));
    expect(onX.get(ids.keyed)).toEqual({
      visibility: 'public',
      paths: new Map([
        ['en-US', path('keyed')],
        ['pl-PL', path('klucz')],
      ]),
    });
    for (const id of [ids.off, ids.underOff, ids.gone]) expect(onX.has(id)).toBe(false);
    const onY = await source.compileAddresses(channelY, [ids.root, ids.keyed]);
    expect(onY.get(ids.root)?.visibility).toBe('public');
    expect(onY.get(ids.keyed)?.paths).toEqual(
      new Map([
        ['en-US', path('channel')],
        ['pl-PL', path('channel')],
      ]),
    );
    expect((await source.compileAddresses(randomUUID(), [ids.root])).size).toBe(0);
  });

  it('answers the address of a reachable category to any visitor, in a language of the channel', async () => {
    const anonymous = { salesChannelId: channelX, customerAccountId: null, organizationId: null };
    expect(await source.visibleAddress(anonymous, ids.root, 'en-US')).toBe(path('root'));
    expect(await source.visibleAddress(anonymous, ids.keyed, 'pl-PL')).toBe(path('klucz'));
    expect(await source.visibleAddress({ ...anonymous, salesChannelId: channelY }, ids.keyed, 'en-US')).toBe(path('channel'));
    expect(await source.visibleAddress(anonymous, ids.off, 'en-US')).toBeNull();
    expect(await source.visibleAddress(anonymous, ids.gone, 'en-US')).toBeNull();
    expect(await source.visibleAddress(anonymous, ids.root, 'de-DE')).toBeNull();
  });

  it('classifies every current key at the channel and language as live, and nothing as former', async () => {
    const items = [
      { languageCode: 'en-US', logicalPath: path('root') },
      { languageCode: 'pl-PL', logicalPath: path('klucz') },
      // The Global key stays a current key of the category where a narrower key overrides it.
      { languageCode: 'pl-PL', logicalPath: path('keyed') },
      // Another language's key only: resolve step 3's 307, not live.
      { languageCode: 'en-US', logicalPath: path('klucz') },
      { languageCode: 'en-US', logicalPath: path('off') },
      { languageCode: 'en-US', logicalPath: path('gone') },
      { languageCode: 'en-US', logicalPath: path('unknown') },
      { languageCode: 'en-US', logicalPath: `/p/${slug('root')}` },
    ];
    const classes = await source.classifyPaths(channelX, items);
    expect(classes.get(addressClassKey('en-US', path('root')))).toBe('live');
    expect(classes.get(addressClassKey('pl-PL', path('klucz')))).toBe('live');
    expect(classes.get(addressClassKey('pl-PL', path('keyed')))).toBe('live');
    expect(classes.size).toBe(3);
    expect([...classes.values()]).not.toContain('former');
    const onY = await source.classifyPaths(channelY, [
      { languageCode: 'en-US', logicalPath: path('channel') },
      { languageCode: 'en-US', logicalPath: path('klucz') },
    ]);
    expect(onY).toEqual(new Map([[addressClassKey('en-US', path('channel')), 'live']]));
  });

  it('resolves a slug path and a bare Global key, and tells which ids an administrator may see', async () => {
    const resolved = await source.resolveKeys(
      [slug('root'), `${slug('root')}/${slug('child')}`, slug('child'), slug('off'), slug('gone'), `${slug('child')}/${slug('root')}`, 'no-such-category'],
      system,
    );
    expect(resolved).toEqual(
      new Map([
        [slug('root'), ids.root],
        [`${slug('root')}/${slug('child')}`, ids.child],
        [slug('child'), ids.child],
        [slug('off'), ids.off],
      ]),
    );
    // The admin category list's rule: every live category, active or not.
    expect(await source.visibleToAdmin([ids.root, ids.off, ids.gone, randomUUID()], system)).toEqual(new Set([ids.root, ids.off]));
  });

  it('answers deleted and unknown ids as missing, and keeps no former addresses', async () => {
    const unknown = randomUUID();
    expect(await source.missing([ids.root, ids.off, ids.gone, unknown])).toEqual(new Set([ids.gone, unknown]));
    expect(await source.formerAddresses(channelX, null, 100)).toEqual({ items: [], next: null });
    expect(await source.formerAddresses(null, null, 100)).toEqual({ items: [], next: null });
  });
});
