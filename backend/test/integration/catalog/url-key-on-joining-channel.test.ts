import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, type CatalogProductCommandPort, type ProductScopedWriteCell } from '@endora-commerce/contracts';
import { SalesChannel, type SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN, scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Issue #3268 — a sales channel has one product per URL key, also when a product joins it. A key set
 * on channel C may be the Global key of a product that is not on C; that product then cannot join C
 * until it has a key of its own there.
 */
describe('a product joining a sales channel where its URL key is taken (#3268)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  let code: string;
  let elsewhere: string;
  const key = (base: string) => `${base}-${fx.run}`;

  const inject = (method: 'PUT' | 'DELETE' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url: `/api/v1/admin${url}`, ...ADMIN, ...(payload ? { payload } : {}) });
  const putKeys = (id: string, body: object) => inject('PUT', `/catalog/products/${id}/url-keys`, body);
  const join = (id: string, to = code) => inject('PUT', `/sales-channels/${to}/product/${id}`, {});
  const errorOf = (res: { body: string }) =>
    (JSON.parse(res.body) as { error: { code: string; message: string; details: Record<string, unknown> } }).error;
  const isOn = async (id: string, on = channel) =>
    (await fx.sql(`select 1 from sales_channel_products where sales_channel_id = ? and product_id = ?`, [on, id])).length === 1;
  const codeOf = async (id: string) => (await fx.sql<{ code: string }>(`select code from sales_channels where id = ?`, [id]))[0]!.code;

  /** `holder` has `text` on the channel; `joiner`, elsewhere, has it as its Global key. */
  async function pair(text: string): Promise<{ holder: string; joiner: string }> {
    const holder = await fx.product({ channels: [channel] });
    const joiner = await fx.product({ channels: [elsewhere] });
    expect((await putKeys(joiner, { globalKey: text })).statusCode).toBe(200);
    const res = await putKeys(holder, { channelKeys: [{ channelId: channel, key: text }] });
    expect(res.statusCode, res.body).toBe(200);
    return { holder, joiner };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
    elsewhere = await fx.channel(['pl-PL']);
    code = await codeOf(channel);
  });

  afterAll(async () => {
    if (h) {
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('is refused with the key, the language, the channel and the other product, and nothing is written', async () => {
    const { holder, joiner } = await pair(key('taken'));
    const res = await join(joiner);
    expect(res.statusCode, res.body).toBe(409);
    expect(errorOf(res)).toMatchObject({
      code: ERROR_CODES.URL_KEY_TAKEN,
      details: {
        code: 'joins_channel',
        key: key('taken'),
        language: 'pl-PL, en-US',
        channel: code,
        product: expect.any(String),
        conflicts: [{ channelId: channel, key: key('taken'), kind: 'current', claimLanguageCode: null, heldByProductId: holder }],
      },
    });
    expect(errorOf(res).message).toContain(code);
    expect(await isOn(joiner)).toBe(false);
  });

  it('joins once it has its own key on that channel, set before it is there', async () => {
    const { joiner } = await pair(key('ahead'));
    expect((await putKeys(joiner, { channelKeys: [{ channelId: channel, key: key('ahead') }] })).statusCode).toBe(409);
    const own = await putKeys(joiner, { channelKeys: [{ channelId: channel, key: key('ahead-own') }] });
    expect(own.statusCode, own.body).toBe(200);
    expect((await join(joiner)).statusCode).toBe(201);
    expect(await isOn(joiner)).toBe(true);
  });

  describe('through the ports alone (issue #4033)', () => {
    const apply = (id: string, cells: ProductScopedWriteCell[]) =>
      withSystemScope('a URL key before joining a channel', () =>
        h.container.resolve<CatalogProductCommandPort>('catalogProductCommandPort').applyScopedValues(id, { cells }, { source: 'erp.sync' }),
      );
    const joinByPort = (id: string) =>
      withSystemScope('joining a channel', () =>
        h.em().fork().transactional((em) => h.container.resolve<SalesChannelMembershipPort>('salesChannelMembershipPort').addToChannel(channel, 'product', id, { em })),
      );
    const C = () => ({ level: 'channel', channelId: channel }) as const;
    const urlKey = (text: string, scope: ProductScopedWriteCell['scope'] = C()): ProductScopedWriteCell => ({ scope, field: 'urlKey', op: { op: 'set', value: text } });
    const keysOf = (id: string) => fx.sql(`select key, language_code from product_url_keys where product_id = ? order by key`, [id]);
    const importsOf = (id: string) =>
      fx.sql<{ state_after: Record<string, unknown> }>(
        `select state_after from audit_log_entries where object_id = ? and action = 'product.scoped_values.import'`,
        [id],
      );

    it('stores a free key for the channel, and the product joins', async () => {
      const { joiner } = await pair(key('port'));
      expect(await joinByPort(joiner)).toMatchObject({ changed: false, admissionRefusals: [{ code: ERROR_CODES.URL_KEY_TAKEN }] });
      expect(await apply(joiner, [urlKey(key('port-own'))])).toEqual({ applied: 1, refused: [], urlKeys: [{ written: true }] });
      const entries = await importsOf(joiner);
      expect(entries).toHaveLength(1);
      expect(entries[0]!.state_after).toMatchObject({ source: 'erp.sync', urlKey: { keys: [{ channelId: channel, key: key('port-own') }] } });
      expect(await isOn(joiner)).toBe(false);
      expect((await joinByPort(joiner)).changed).toBe(true);
      expect(await isOn(joiner)).toBe(true);
    });

    it('stores a key per language of that channel, in its spelling, and takes one back', async () => {
      const { joiner } = await pair(key('port-lang'));
      const at = (languageCode: string) => ({ level: 'channel_language', channelId: channel, languageCode }) as const;
      await apply(joiner, [urlKey(key('port-lang-en'), at('en-us')), urlKey(key('port-lang-pl'), at('pl-PL'))]);
      expect(await keysOf(joiner)).toEqual([
        { key: key('port-lang-en'), language_code: 'en-US' },
        { key: key('port-lang-pl'), language_code: 'pl-PL' },
      ]);
      await apply(joiner, [{ scope: at('en-US'), field: 'urlKey', op: { op: 'inherit' } }]);
      expect(await keysOf(joiner)).toEqual([{ key: key('port-lang-pl'), language_code: 'pl-PL' }]);
    });

    it('answers a taken key as always and stores nothing', async () => {
      const { holder, joiner } = await pair(key('port-taken'));
      expect(await apply(joiner, [urlKey(key('port-taken'))])).toMatchObject({
        applied: 0,
        refused: [],
        urlKeys: [{ written: false, issue: { channelId: channel, key: key('port-taken'), heldByProductId: holder, kind: 'current' } }],
      });
      expect(await keysOf(joiner)).toEqual([]);
      expect(await importsOf(joiner)).toEqual([]);
    });

    it('refuses every other cell of that channel, and a key where no channel or language is', async () => {
      const { joiner } = await pair(key('port-other'));
      const result = await apply(joiner, [
        { scope: C(), field: 'name', op: { op: 'set', value: 'x' } },
        urlKey(key('port-other-own')),
        { scope: C(), field: 'status', op: { op: 'set', value: 'inactive' } },
        urlKey(key('port-other-de'), { level: 'channel_language', channelId: channel, languageCode: 'de-DE' }),
        urlKey(key('port-other-no'), { level: 'channel', channelId: '00000000-0000-4000-8000-00000000dead' }),
      ]);
      expect(result.refused.map(({ index, code: refusal }) => [index, refusal])).toEqual([0, 2, 3, 4].map((index) => [index, 'SCOPE_INVALID']));
      expect(result).toMatchObject({ applied: 1, urlKeys: [{ written: true }] });
      expect(await keysOf(joiner)).toEqual([{ key: key('port-other-own'), language_code: null }]);
    });
  });

  it('a language key of its own does not free the other languages', async () => {
    const { joiner } = await pair(key('part'));
    await putKeys(joiner, { channelKeys: [{ channelId: channel, languageCode: 'pl-PL', key: key('part-pl') }] });
    expect((await join(joiner)).statusCode).toBe(409);
    await putKeys(joiner, { channelKeys: [{ channelId: channel, languageCode: 'en-US', key: key('part-en') }] });
    expect((await join(joiner)).statusCode).toBe(201);
  });

  it('a former address of another product is refused too, and the key editor can take it over', async () => {
    const { holder, joiner } = await pair(key('former'));
    await putKeys(holder, { channelKeys: [{ channelId: channel, key: key('former-new') }] });
    const res = await join(joiner);
    expect(res.statusCode, res.body).toBe(409);
    expect(errorOf(res).details).toMatchObject({ code: 'joins_channel_former', key: key('former') });
    const write = { channelKeys: [{ channelId: channel, key: key('former') }] };
    expect(errorOf(await putKeys(joiner, write)).code).toBe(ERROR_CODES.URL_KEY_REDIRECT_TAKEOVER_REQUIRED);
    expect((await putKeys(joiner, { ...write, confirmTakeover: [key('former')] })).statusCode).toBe(200);
    expect((await join(joiner)).statusCode).toBe(201);
  });

  it('a key replaced on a channel the product is not on leads on from there', async () => {
    const p = await fx.product({ channels: [elsewhere] });
    await putKeys(p, { channelKeys: [{ channelId: channel, key: key('early') }] });
    await putKeys(p, { channelKeys: [{ channelId: channel, key: key('early-2') }] });
    expect(await fx.sql(`select key, language_code from product_url_redirects where product_id = ? order by language_code`, [p])).toEqual([
      { key: key('early'), language_code: 'en-US' },
      { key: key('early'), language_code: 'pl-PL' },
    ]);
  });

  it('a Global key changed while the product is away leaves nothing on that channel', async () => {
    const p = await fx.product({ channels: [elsewhere] });
    await putKeys(p, { channelKeys: [{ channelId: channel, languageCode: 'pl-PL', key: key('away-pl') }] });
    await putKeys(p, { globalKey: key('away-global') });
    expect(await fx.sql(`select 1 from product_url_redirects where product_id = ? and sales_channel_id = ?`, [p, channel])).toEqual([]);
  });

  it('an unknown channel and a language it does not offer are refused', async () => {
    const p = await fx.product({ channels: [elsewhere] });
    const unknown = await putKeys(p, { channelKeys: [{ channelId: '00000000-0000-4000-8000-000000000001', key: key('nowhere') }] });
    expect(unknown.statusCode).toBe(422);
    const language = await putKeys(p, { channelKeys: [{ channelId: channel, languageCode: 'de-DE', key: key('nowhere') }] });
    expect(errorOf(language)).toMatchObject({ code: ERROR_CODES.SCOPE_INVALID, details: { reason: 'language_not_offered' } });
  });

  it('a key stored for a language the channel does not offer stands in nobody’s way', async () => {
    const stored = async (product: string, language: string | null, text: string) =>
      fx.sql(`insert into product_url_keys (id, product_id, sales_channel_id, language_code, key, created_at, updated_at) values (gen_random_uuid(), ?, ?, ?, ?, now(), now())`, [product, channel, language, text]);
    // The joining product's own, over the Global key a member uses there.
    const member = await fx.product({ channels: [channel] });
    await putKeys(member, { globalKey: key('gone') });
    const joiner = await fx.product({ channels: [elsewhere] });
    await stored(joiner, 'de-DE', key('gone'));
    expect((await join(joiner)).statusCode).toBe(201);
    // The other way round.
    const holder = await fx.product({ channels: [channel] });
    await stored(holder, 'de-DE', key('gone-too'));
    const second = await fx.product({ channels: [elsewhere] });
    await putKeys(second, { globalKey: key('gone-too') });
    expect((await join(second)).statusCode).toBe(201);
    // A key for the whole channel counts while every language has its own: it opens again without one.
    const third = await fx.product({ channels: [elsewhere] });
    await putKeys(third, { globalKey: key('whole') });
    await stored(holder, null, key('whole'));
    await stored(holder, 'pl-PL', key('whole-pl'));
    await stored(holder, 'en-US', key('whole-en'));
    expect((await join(third)).statusCode).toBe(409);
  });

  describe('waiting for another write', () => {
    const fallbackId = async () => (await fx.sql<{ id: string }>(`select id from sales_channels where system_default`))[0]!.id;
    const holding = async (channelId: string, as: '' | '_shared', work: () => Promise<void>) =>
      h.em().fork().transactional(async (tx) => {
        await tx.execute(`select pg_advisory_xact_lock${as}(hashtextextended(?, 0))`, [`catalog.product-url-keys:${channelId}`]);
        await work();
      });
    const create = (sku: string) =>
      inject('POST', '/catalog/products', {
        sku, type: 'simple', name: sku, description: '', categoryIds: [], attributeValues: {}, visibility: 'public', status: 'active',
      });

    it('a create that waited too long can be sent again, and leaves no product', async () => {
      const sku = `WAIT-${fx.run}`;
      await holding(await fallbackId(), '', async () => {
        const res = await create(sku);
        expect(res.statusCode, res.body).toBe(409);
        expect(errorOf(res).code).toBe(ERROR_CODES.PRODUCT_URL_KEYS_BUSY);
      });
      expect(await fx.sql(`select 1 from products where sku = ?`, [sku])).toEqual([]);
      expect((await create(sku)).statusCode).toBe(201);
      const [made] = await fx.sql<{ id: string }>(`select id from products where sku = ?`, [sku]);
      expect(await isOn(made!.id, await fallbackId())).toBe(true);
      await fx.sql(`delete from products where sku = ?`, [sku]);
    }, 30_000);

    it('a key write answers the same, and creates and key writes do not wait for each other', async () => {
      const p = await fx.product({ channels: [channel] });
      const write = () => putKeys(p, { channelKeys: [{ channelId: channel, key: key('waits') }] });
      await holding(channel, '', async () => {
        expect(errorOf(await write()).code).toBe(ERROR_CODES.PRODUCT_URL_KEYS_BUSY);
      });
      await holding(channel, '_shared', async () => {
        expect((await write()).statusCode).toBe(200);
        const other = await fx.product({ channels: [elsewhere] });
        expect((await join(other)).statusCode).toBe(201);
      });
    }, 30_000);

    it('a Global key waits for a large join, also on a channel the product is not on', async () => {
      const p = await fx.product({ channels: [elsewhere] });
      await holding(channel, '', async () => {
        expect(errorOf(await putKeys(p, { globalKey: key('global-waits') })).code).toBe(ERROR_CODES.PRODUCT_URL_KEYS_BUSY);
      });
    }, 30_000);

    it('takes every channel before any key when a product joins several, so two of them never wait in a circle', async () => {
      const [a, b] = [channel, elsewhere].sort() as [string, string];
      const membership = h.container.resolve<SalesChannelMembershipPort>('salesChannelMembershipPort');
      const p = await fx.product();
      const text = key('circle');
      await fx.sql(`insert into product_url_keys (id, product_id, sales_channel_id, language_code, key, created_at, updated_at) values (gen_random_uuid(), ?, ?, null, ?, now(), now())`, [p, a, text]);
      let joining: Promise<unknown> = Promise.resolve();
      // The second channel is held: the join must not hold a key of the first one while it waits.
      await holding(b, '', async () => {
        joining = membership.replaceChannelsForEntity('product', p, [a, b]);
        await expect
          .poll(async () => (await fx.sql(`select 1 from pg_locks where locktype = 'advisory' and not granted`)).length, { timeout: 4000 })
          .toBeGreaterThan(0);
        const [free] = await fx.sql<{ free: boolean }>(`select pg_try_advisory_xact_lock(hashtextextended(?, 0)) as free`, [`catalog.url-key:${text}`]);
        expect(free!.free).toBe(true);
      });
      await joining;
      expect([await isOn(p, a), await isOn(p, b)]).toEqual([true, true]);
    }, 30_000);

    it('reads the channel’s languages under the lock, also when the transaction had read the channel before', async () => {
      const own = await fx.channel(['pl-PL']);
      const [holder, joiner] = [await fx.product({ channels: [own] }), await fx.product({ channels: [elsewhere] })];
      const text = key('fresh');
      await fx.sql(`insert into product_url_keys (id, product_id, sales_channel_id, language_code, key, created_at, updated_at) values (gen_random_uuid(), ?, ?, 'en-US', ?, now(), now())`, [holder, own, text]);
      await fx.sql(`update products set slug = ? where id = ?`, [text, joiner]);
      const membership = h.container.resolve<SalesChannelMembershipPort>('salesChannelMembershipPort');
      const added = await h.em().fork().transactional(async (em) => {
        await em.findOneOrFail(SalesChannel, { id: own });
        // Another transaction adds the language the other product's key is stored for.
        await fx.sql(`update sales_channels set languages = '["pl-PL","en-US"]' where id = ?`, [own]);
        return membership.addToChannel(own, 'product', joiner, { em });
      });
      expect(added).toMatchObject({ changed: false, admissionRefusals: [{ entityId: joiner, code: ERROR_CODES.URL_KEY_TAKEN }] });
    });

    it('leaves the caller’s own lock_timeout as it was', async () => {
      const p = await fx.product({ channels: [elsewhere] });
      const membership = h.container.resolve<SalesChannelMembershipPort>('salesChannelMembershipPort');
      await h.em().fork().transactional(async (em) => {
        await em.execute(`select set_config('lock_timeout', '7s', true)`);
        expect((await membership.addToChannel(channel, 'product', p, { em })).changed).toBe(true);
        expect(await em.execute(`select current_setting('lock_timeout') as value`)).toEqual([{ value: '7s' }]);
      });
    });
  });

  it('a bulk assignment adds the others and reports each one left off', async () => {
    const { joiner } = await pair(key('bulk'));
    const free = await fx.product({ channels: [elsewhere] });
    const res = await inject('POST', '/catalog/products/bulk-update', {
      productIds: [joiner, free],
      fields: { salesChannels: { mode: 'replace', channelIds: [channel] } },
    });
    expect(res.statusCode, res.body).toBe(200);
    const { summary, results } = (JSON.parse(res.body) as { data: { summary: object; results: Array<Record<string, unknown>> } }).data;
    expect(summary).toMatchObject({ succeeded: 1, skipped: 1, failed: 0 });
    expect(results.find((r) => r['productId'] === joiner)).toMatchObject({
      status: 'skipped',
      reason: 'url_key_taken',
      details: { code: 'URL_KEY_TAKEN', urlKeyConflicts: [{ channelCode: code, key: key('bulk'), language: 'pl-PL, en-US', productName: expect.any(String) }] },
    });
    // Left where it was: a refused replace takes no channel away.
    expect([await isOn(joiner), await isOn(joiner, elsewhere), await isOn(free), await isOn(free, elsewhere)]).toEqual([false, true, true, false]);
  });

  it('a batch leaves the same ones off, and a product already there is not asked about', async () => {
    const { holder, joiner } = await pair(key('batch'));
    const free = await fx.product({ channels: [elsewhere] });
    const membership = h.container.resolve<SalesChannelMembershipPort>('salesChannelMembershipPort');
    const result = await membership.addManyToChannel(channel, 'product', [holder, joiner, free]);
    expect(result.changedIds).toEqual([free]);
    expect(result.admissionRefusals).toEqual([expect.objectContaining({ entityId: joiner, code: ERROR_CODES.URL_KEY_TAKEN })]);
  });

  it('a join and a key write of one channel wait for each other: one of the two is refused', async () => {
    for (let i = 0; i < 4; i += 1) {
      const text = key(`race-${i}`);
      const holder = await fx.product({ channels: [channel] });
      const joiner = await fx.product({ channels: [elsewhere] });
      await putKeys(joiner, { globalKey: text });
      const [write, joined] = await Promise.all([putKeys(holder, { channelKeys: [{ channelId: channel, key: text }] }), join(joiner)]);
      expect([write.statusCode === 200, joined.statusCode === 201].filter(Boolean), `${write.body} ${joined.body}`).toHaveLength(1);
    }
  });

  it('deleting a channel names the products the default channel cannot take, and works once they have a key there', async () => {
    const [fallback] = await fx.sql<{ id: string }>(`select id from sales_channels where system_default`);
    const closing = await fx.channel(['pl-PL']);
    const closingCode = await codeOf(closing);
    // A new product starts on the default channel; this one is on the closing channel alone.
    const joiner = await fx.product({ channels: [closing] });
    await fx.sql(`delete from sales_channel_products where sales_channel_id = ? and product_id = ?`, [fallback!.id, joiner]);
    const holder = await fx.product();
    await putKeys(joiner, { globalKey: key('closing') });
    expect((await putKeys(holder, { channelKeys: [{ channelId: fallback!.id, key: key('closing') }] })).statusCode).toBe(200);
    const remove = () => inject('DELETE', `/sales-channels/${closingCode}?fallbackToDefault=true`);
    const refused = await remove();
    expect(refused.statusCode, refused.body).toBe(422);
    expect(errorOf(refused)).toMatchObject({
      code: ERROR_CODES.ENTITY_WOULD_HAVE_ZERO_CHANNELS,
      details: {
        code: 'default_channel_refuses',
        hasMore: false,
        refusals: [{ entityId: joiner, entityName: expect.any(String), code: ERROR_CODES.URL_KEY_TAKEN, details: { key: key('closing') } }],
      },
    });
    expect(await isOn(joiner, closing)).toBe(true);
    // The same for a product taken off its last channel.
    const lastOne = await inject('DELETE', `/sales-channels/${closingCode}/product/${joiner}?fallbackToDefault=true`);
    expect(lastOne.statusCode, lastOne.body).toBe(409);
    expect(errorOf(lastOne).details['code']).toBe('moves_to_default');
    expect(errorOf(lastOne).message).toContain('repeat the removal');
    expect((await putKeys(joiner, { channelKeys: [{ channelId: fallback!.id, key: key('closing-own') }] })).statusCode).toBe(200);
    const done = await remove();
    expect(done.statusCode, done.body).toBe(204);
    expect(await isOn(joiner, fallback!.id)).toBe(true);
  });
});
