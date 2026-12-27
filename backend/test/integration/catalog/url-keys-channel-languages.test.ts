import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN, scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Issue #3268 — which of its keys a product uses on a sales channel depends on the languages the
 * channel offers. A language that would give two products one address is refused; otherwise the
 * redirects follow the languages: none stays for a key a language now uses, and a key no language
 * uses any more leads to the product.
 */
describe('URL keys when a sales channel changes its languages (#3268)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  let code: string;
  let serial = 0;
  let text: string;

  const inject = (method: 'PUT' | 'PATCH', url: string, payload?: object) =>
    h.app.inject({ method, url: `/api/v1${url}`, ...ADMIN, ...(payload ? { payload } : {}) });
  const setKeys = async (id: string, ...entries: Array<[language: string | null, key: string]>) => {
    const res = await inject('PUT', `/admin/catalog/products/${id}/url-keys`, {
      channelKeys: entries.map(([languageCode, key]) => ({ channelId: channel, languageCode, key })),
    });
    expect(res.statusCode, res.body).toBe(200);
  };
  const setGlobal = async (id: string, key: string) =>
    expect((await inject('PUT', `/admin/catalog/products/${id}/url-keys`, { globalKey: key })).statusCode).toBe(200);
  const offer = async (...languages: string[]) => {
    const [row] = await fx.sql<{ version: number }>(`select version from sales_channels where id = ?`, [channel]);
    return inject('PATCH', `/admin/sales-channels/${code}`, { languages, defaultLanguage: languages[0], currencies: ['PLN'], defaultCurrency: 'PLN', expectedVersion: row!.version });
  };
  const redirects = async (id: string) =>
    (await fx.sql<{ at: string }>(`select language_code || ' ' || key as at from product_url_redirects where product_id = ? order by 1`, [id])).map((r) => r.at);
  const ofText = async (id: string) => (await redirects(id)).filter((at) => at.endsWith(` ${text}`));
  const resolve = async (key: string, language: string) =>
    (
      JSON.parse(
        (await h.app.inject({ url: `/api/v1/catalog/products/resolve/${key}`, headers: { 'x-sales-channel': code, 'accept-language': language } })).body,
      ) as { data?: Record<string, unknown>; error?: { code: string } }
    );

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
  });
  beforeEach(() => {
    text = `lang-${(serial += 1)}-${fx.run}`;
  });
  afterAll(async () => {
    if (h) {
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });
  async function on(...languages: string[]): Promise<void> {
    channel = await fx.channel(languages);
    code = (await fx.sql<{ code: string }>(`select code from sales_channels where id = ?`, [channel]))[0]!.code;
  }

  /** A member whose Global key `key` no language of the channel uses: the only one has its own. */
  async function unusedGlobalKey(key: string): Promise<string> {
    const id = await fx.product({ channels: [channel] });
    await setKeys(id, ['pl-PL', `${key}-pl`]);
    await setGlobal(id, key);
    return id;
  }

  it('refuses a language in which products would use a key others have there, with their number and the first few', async () => {
    await on('pl-PL');
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      ids.push(await unusedGlobalKey(`${text}-${i}`));
      await setKeys(await fx.product({ channels: [channel] }), [null, `${text}-${i}`]);
    }
    const res = await offer('pl-PL', 'en-US');
    expect(res.statusCode, res.body).toBe(409);
    const { error } = JSON.parse(res.body) as { error: { code: string; message: string; details: { total: number; languages: string; conflicts: unknown[] } } };
    expect(error.code).toBe(ERROR_CODES.CHANNEL_LANGUAGE_URL_KEY_CONFLICTS);
    expect(error.details).toMatchObject({ total: 6, languages: 'en-US' });
    // The answer lists them all, the sentence the first five.
    expect(error.details.conflicts).toHaveLength(6);
    expect(error.message).toContain('6');
    expect(error.message).toContain(`${text}-0`);
    expect(error.message).toContain(`${text}-4`);
    expect(error.message).not.toContain(`${text}-5`);
    expect(await fx.sql(`select languages from sales_channels where id = ?`, [channel])).toEqual([{ languages: ['pl-PL'] }]);

    // A key for the whole channel is what the new language uses instead.
    for (const [i, id] of ids.entries()) await setKeys(id, [null, `${text}-own-${i}`]);
    expect((await offer('pl-PL', 'en-US')).statusCode).toBe(200);
  });

  it('counts a key stored for the new language, whoever joined first', async () => {
    await on('pl-PL', 'en-US');
    const [stored, joined] = [await fx.product({ channels: [channel] }), await fx.product()];
    await setKeys(stored, ['en-US', text]);
    expect((await offer('pl-PL')).statusCode).toBe(200);
    // The stored key opens nowhere, so another product may join with that text as its Global key.
    await setGlobal(joined, `${text}-x`);
    await fx.sql(`update products set slug = ? where id = ?`, [text, joined]);
    const join = await inject('PUT', `/admin/sales-channels/${code}/product/${joined}`, {});
    expect(join.statusCode, join.body).toBe(201);

    const res = await offer('pl-PL', 'en-US');
    expect(res.statusCode, res.body).toBe(409);
    const { error } = JSON.parse(res.body) as { error: { code: string; details: { total: number; conflicts: object[] } } };
    expect(error.code).toBe(ERROR_CODES.CHANNEL_LANGUAGE_URL_KEY_CONFLICTS);
    // The product with the Global key is the one a key for the whole channel sets apart.
    expect(error.details).toMatchObject({ total: 1, conflicts: [{ key: text, productId: joined, heldByProductId: stored }] });
    expect((await resolve(text, 'pl-PL')).data).toMatchObject({ kind: 'product', productId: joined });
    await setKeys(joined, [null, `${text}-own`]);
    // The old address is the other product's text now: no redirect takes it, to either of the two.
    expect(await ofText(joined)).toEqual([]);
    expect((await resolve(text, 'pl-PL')).error?.code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
    expect((await resolve(`${text}-own`, 'pl-PL')).data).toMatchObject({ kind: 'product', productId: joined });
    expect((await offer('pl-PL', 'en-US')).statusCode).toBe(200);
    expect((await resolve(text, 'en-US')).data).toMatchObject({ kind: 'product', productId: stored });
  });

  it('gives a key in use the place of another product’s redirect that a returning language wakes', async () => {
    await on('pl-PL', 'en-US');
    const [former, current] = [await fx.product({ channels: [channel] }), await fx.product()];
    // The first product leaves a redirect in both languages; only the English one stays, asleep.
    await setKeys(former, [null, text]);
    await setKeys(former, [null, `${text}-new`]);
    await fx.sql(`delete from product_url_redirects where product_id = ? and language_code = 'pl-PL'`, [former]);
    expect((await offer('pl-PL')).statusCode).toBe(200);
    await fx.sql(`update products set slug = ? where id = ?`, [text, current]);
    const join = await inject('PUT', `/admin/sales-channels/${code}/product/${current}`, {});
    expect(join.statusCode, join.body).toBe(201);
    expect(await ofText(former)).toEqual([`en-US ${text}`]);

    expect((await offer('pl-PL', 'en-US')).statusCode).toBe(200);
    expect(await ofText(former)).toEqual([]);
    expect((await resolve(text, 'en-US')).data).toMatchObject({ kind: 'product', productId: current });
    const [entry] = await fx.sql<{ before: object }>(
      `select state_before as before from audit_log_entries where action = 'sales_channel.product_url_redirects.follow_languages' and object_id = ? order by acted_at desc limit 1`,
      [channel],
    );
    expect(entry!.before).toMatchObject({ redirectsDeletedCount: 1, redirectsTakenFromOthersCount: 1, redirectsDeleted: [{ productId: former, languageCode: 'en-US', key: text }] });
    // Its next key change leaves the redirect in both languages; none was in the way.
    await setKeys(current, [null, `${text}-own`]);
    expect(await ofText(current)).toEqual([`en-US ${text}`, `pl-PL ${text}`]);
  });

  it('gives a key the new language begins to use the place of another product’s redirect, whichever language it is in', async () => {
    await on('pl-PL', 'en-US');
    const [former, current] = [await fx.product({ channels: [channel] }), await fx.product()];
    await setKeys(current, ['en-US', text], ['pl-PL', `${text}-pl`]);
    expect((await offer('pl-PL')).statusCode).toBe(200);
    expect((await inject('PUT', `/admin/sales-channels/${code}/product/${current}`, {})).statusCode).toBe(201);
    await fx.sql(
      `insert into product_url_redirects (id, product_id, sales_channel_id, language_code, key, created_at) select gen_random_uuid(), ?, ?, l, ?, now() from unnest(array['pl-PL', 'en-US']) l`,
      [former, channel, text],
    );
    const res = await offer('pl-PL', 'en-US');
    expect(res.statusCode, res.body).toBe(200);
    expect(await ofText(former)).toEqual([]);
    expect((await resolve(text, 'en-US')).data).toMatchObject({ kind: 'product', productId: current });
    expect((await resolve(text, 'pl-PL')).data).toMatchObject({ kind: 'redirect', key: `${text}-pl`, permanent: false });
  });

  it('drops the redirect of a key the new language uses, so the other language answers for now, not for good', async () => {
    await on('pl-PL');
    const id = await fx.product({ channels: [channel] });
    await setGlobal(id, text);
    await setKeys(id, ['pl-PL', `${text}-pl`]);
    expect(await redirects(id)).toContain(`pl-PL ${text}`);
    expect((await resolve(text, 'pl-PL')).data).toMatchObject({ kind: 'redirect', permanent: true });

    expect((await offer('pl-PL', 'en-US')).statusCode).toBe(200);
    expect(await redirects(id)).not.toContain(`pl-PL ${text}`);
    expect((await resolve(text, 'en-US')).data).toMatchObject({ kind: 'product', productId: id });
    expect((await resolve(text, 'pl-PL')).data).toMatchObject({ kind: 'redirect', key: `${text}-pl`, permanent: false });
  });

  it.each([
    ['Global', false],
    ['Channel', true],
  ])('keeps a redirect for a %s key only the removed language used', async (_name, own) => {
    await on('pl-PL', 'en-US');
    const id = await fx.product({ channels: [channel] });
    if (own) await setKeys(id, [null, text]);
    else await setGlobal(id, text);
    await setKeys(id, ['pl-PL', `${text}-pl`]);
    expect((await resolve(text, 'pl-PL')).data).toMatchObject({ permanent: false });

    expect((await offer('pl-PL')).statusCode).toBe(200);
    expect((await redirects(id)).filter((at) => at.includes(text))).toEqual([`pl-PL ${text}`]);
    expect((await resolve(text, 'pl-PL')).data).toMatchObject({ kind: 'redirect', key: `${text}-pl`, permanent: true });
  });

  it('writes nothing for a key still used, for a product off the channel, or when the languages stay', async () => {
    await on('pl-PL', 'en-US');
    const [used, off] = [await fx.product({ channels: [channel] }), await fx.product()];
    await setGlobal(used, text);
    await setGlobal(off, `${text}-off`);
    await setKeys(off, ['pl-PL', `${text}-off-pl`]);
    const before = [await redirects(used), await redirects(off)];
    expect((await offer('en-US', 'pl-PL')).statusCode).toBe(200);
    expect((await offer('pl-PL')).statusCode).toBe(200);
    expect([await redirects(used), await redirects(off)]).toEqual(before);
    const audits = await fx.sql<{ n: number }>(
      `select count(*)::int as n from audit_log_entries where action = 'sales_channel.product_url_redirects.follow_languages' and object_id = ?`,
      [channel],
    );
    expect(audits[0]!.n).toBe(1);
  });
});
