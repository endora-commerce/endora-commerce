import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addressClassKey, type UrlAddressSource } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T035 (product) — catalog's `product` address source, as registered in
 * `urlAddressSourceRegistry` by catalog's contribution hook, over the database: addresses and
 * visibility per channel, the visitor's own reachability, live and former keys, SKU resolution,
 * deleted products and the former keys it keeps (`contracts/events-and-ports.md` §3).
 */

const ORG = randomUUID();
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
