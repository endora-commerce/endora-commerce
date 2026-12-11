import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ListTranslationsResponseSchema,
  RefreshStorefrontCatalogueResponseSchema,
  StorefrontTranslationOverridesResponseSchema,
  TRANSLATION_CSV_COLUMNS,
  parseCsv,
  serializeCsv,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';

/**
 * Spec 206 WP-7 (FR-003, FR-008 a, FR-052, FR-054; `contracts/http-api.md`
 * § *Admin — storefront surface* and § *Public — storefront delivery*),
 * T070–T073, through the composed server:
 *
 *   - the catalogue is pulled from a running storefront — here a local HTTP
 *     server standing in for the Next app's `GET /api/i18n/catalogue`, which
 *     also records the revalidation calls `StorefrontRevalidator` posts;
 *   - the editor lists and writes storefront keys;
 *   - `GET /api/v1/i18n/storefront-overrides` serves only the operator's
 *     storefront wording of the language, on the channel the middleware
 *     resolved, with an ETag;
 *   - each write posts the cache tags WP-8 reads with.
 */

const BASE = '/api/v1/admin/i18n';
const DELIVERY = '/api/v1/i18n/storefront-overrides';
const SECRET = 'wp7-revalidate-secret';

const CATALOGUE = {
  hash: 'c'.repeat(64),
  locales: {
    'en-US': {
      'wp7.cart.add': 'Add to cart',
      'wp7.cart.items.one': '{count} item',
      'wp7.cart.items.other': '{count} items',
      'wp7.nav.home': 'Home',
    },
    'pl-PL': {
      'wp7.cart.add': 'Dodaj do koszyka',
      'wp7.cart.items.one': '{count} pozycja',
      'wp7.cart.items.few': '{count} pozycje',
      'wp7.cart.items.many': '{count} pozycji',
      'wp7.cart.items.other': '{count} pozycji',
      'wp7.nav.home': 'Strona główna',
    },
  },
};

interface FakeStorefront {
  server: Server;
  url: string;
  up: boolean;
  catalogue: typeof CATALOGUE | { hash: string; locales: Record<string, Record<string, string>> };
  catalogueCalls: Array<string | null>;
  revalidated: string[][];
}

async function startStorefront(): Promise<FakeStorefront> {
  const fake = { up: true, catalogue: CATALOGUE, catalogueCalls: [], revalidated: [] } as unknown as FakeStorefront;
  fake.server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (!fake.up) {
      res.writeHead(503).end();
      return;
    }
    if (req.method === 'GET' && req.url === '/api/i18n/catalogue') {
      const ifNoneMatch = (req.headers['if-none-match'] as string | undefined) ?? null;
      fake.catalogueCalls.push(ifNoneMatch);
      const etag = `"${fake.catalogue.hash}"`;
      if (ifNoneMatch === etag) {
        res.writeHead(304, { ETag: etag }).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag }).end(JSON.stringify(fake.catalogue));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/revalidate') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        if (req.headers['x-revalidate-secret'] === SECRET) {
          fake.revalidated.push((JSON.parse(body) as { tags: string[] }).tags);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"revalidated":true}');
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  return fake;
}

describe('the storefront surface (spec 206 WP-7)', () => {
  let h: BackendServerHandle;
  let storefront: FakeStorefront;
  const stamp = Date.now();
  const READER = `stub-wp7-reader-${stamp}`;
  const WRITER = `stub-wp7-writer-${stamp}`;
  const codeA = `wp7a${String(stamp).slice(-8)}`;
  const codeB = `wp7b${String(stamp).slice(-8)}`;
  const codeClosed = `wp7c${String(stamp).slice(-8)}`;
  let channelA = '';
  let channelB = '';
  let channelClosed = '';
  const savedEnv = { base: process.env['STOREFRONT_BASE_URL'], secret: process.env['REVALIDATE_SECRET'] };

  async function call(
    method: 'GET' | 'PUT' | 'DELETE' | 'POST',
    url: string,
    options: { session?: string; payload?: unknown; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; body: Record<string, any>; headers: Record<string, unknown> }> {
    const res = await h.app.inject({
      method,
      url,
      ...(options.payload === undefined ? {} : { payload: options.payload as object }),
      ...(options.session === undefined ? {} : { cookies: { b2b_session: options.session } }),
      ...(options.headers === undefined ? {} : { headers: options.headers }),
    });
    return {
      status: res.statusCode,
      body: res.body === '' ? {} : (res.json() as Record<string, any>),
      headers: res.headers as Record<string, unknown>,
    };
  }

  const identity = (key: string, language: string, salesChannelId: string | null = null) => ({
    surface: 'storefront',
    namespace: 'storefront',
    key,
    language,
    salesChannelId,
  });

  async function put(key: string, language: string, forms: Record<string, string>, salesChannelId: string | null = null) {
    const res = await call('PUT', `${BASE}/translations/override`, {
      session: WRITER,
      payload: { ...identity(key, language, salesChannelId), forms },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  }

  async function clear(): Promise<void> {
    await h.em().execute(`delete from "translation_overrides" where "surface" = 'storefront' and "key" like 'wp7.%'`);
    await h.em().execute(`delete from "translation_overrides" where "surface" = 'platform' and "namespace" = '_i18n' and "key" = 'profile.changePassword'`);
  }

  async function delivered(query: string, headers?: Record<string, string>) {
    const res = await call('GET', `${DELIVERY}?${query}`, headers === undefined ? {} : { headers });
    return res;
  }

  beforeAll(async () => {
    storefront = await startStorefront();
    process.env['STOREFRONT_BASE_URL'] = storefront.url;
    process.env['REVALIDATE_SECRET'] = SECRET;
    h = await setupBackendServer();
    const em = h.em();
    async function admin(label: string, permissions: readonly string[]): Promise<string> {
      const role = em.create(AdminRole, { code: `wp7_${label}_${stamp}`, name: `wp7 ${label}`, permissions: [...permissions] });
      await em.persist(role).flush();
      const account = em.create(AdminUser, {
        email: `wp7-${label}-${stamp}@audit.local`,
        passwordHash: 'x'.repeat(60),
        firstName: 'Wp7',
        lastName: label,
        adminRoleId: role.id,
      });
      await em.persist(account).flush();
      return account.id;
    }
    ADMIN_COOKIES[READER] = { adminUserId: await admin('reader', ['translations:read']) };
    ADMIN_COOKIES[WRITER] = { adminUserId: await admin('writer', ['translations:read', 'translations:write']) };

    const channel = (code: string, anonymousAccess = true) =>
      em.create(SalesChannel, {
        code,
        name: { en: code },
        defaultLanguage: 'pl',
        languages: ['pl', 'en'],
        defaultCurrency: 'PLN',
        currencies: ['PLN'],
        active: true,
        anonymousAccess,
      });
    const a = channel(codeA);
    const b = channel(codeB);
    const closed = channel(codeClosed, false);
    await em.persist([a, b, closed]).flush();
    channelA = a.id;
    channelB = b.id;
    channelClosed = closed.id;
    await h.salesChannels.cache.invalidateAll();
    await clear();
  });

  afterAll(async () => {
    if (h) {
      await clear();
      await h.em().execute(`delete from "translation_catalogue_snapshots" where "surface" = 'storefront'`);
      await h.em().execute(`delete from "sales_channels" where "id" in (?, ?, ?)`, [channelA, channelB, channelClosed]);
      await teardownBackendServer(h);
    }
    await new Promise<void>((resolve) => storefront?.server.close(() => resolve()));
    if (savedEnv.base === undefined) delete process.env['STOREFRONT_BASE_URL'];
    else process.env['STOREFRONT_BASE_URL'] = savedEnv.base;
    if (savedEnv.secret === undefined) delete process.env['REVALIDATE_SECRET'];
    else process.env['REVALIDATE_SECRET'] = savedEnv.secret;
  });

  beforeEach(() => {
    storefront.up = true;
    storefront.revalidated.length = 0;
  });

  describe('the catalogue pull and the refresh route (T070)', () => {
    it('refuses the refresh without translations:write', async () => {
      const res = await call('POST', `${BASE}/translations/storefront-catalogue/refresh`, { session: READER });
      expect(res.status).toBe(403);
    });

    it('pulls the catalogue and answers its hash; a second refresh revalidates with If-None-Match', async () => {
      const first = await call('POST', `${BASE}/translations/storefront-catalogue/refresh`, { session: WRITER });
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(RefreshStorefrontCatalogueResponseSchema.parse(first.body).data.hash).toBe(CATALOGUE.hash);
      const second = await call('POST', `${BASE}/translations/storefront-catalogue/refresh`, { session: WRITER });
      expect(second.status).toBe(200);
      expect(storefront.catalogueCalls.at(-1)).toBe(`"${CATALOGUE.hash}"`);
      const rows = (await h.em().execute(
        `select "language", "hash" from "translation_catalogue_snapshots" where "surface" = 'storefront' order by "language"`,
      )) as Array<{ language: string; hash: string }>;
      expect(rows.map((row) => row.language)).toEqual(['en', 'pl']);
    });

    it('answers 502 STOREFRONT_CATALOGUE_UNAVAILABLE when the storefront is down, and keeps the stored copy', async () => {
      storefront.up = false;
      const res = await call('POST', `${BASE}/translations/storefront-catalogue/refresh`, { session: WRITER });
      expect(res.status).toBe(502);
      expect(res.body['error']?.code).toBe('STOREFRONT_CATALOGUE_UNAVAILABLE');
      const list = await call('GET', `${BASE}/translations?surface=storefront&languages=pl&q=wp7.`, { session: READER });
      expect(list.status).toBe(200);
      expect(ListTranslationsResponseSchema.parse(list.body).data.items.map((row) => row.key)).toContain('wp7.cart.add');
    });
  });

  describe('the editor on the storefront surface (T073)', () => {
    it('lists the storefront keys with their defaults, a plural group as one row', async () => {
      const res = await call('GET', `${BASE}/translations?surface=storefront&languages=pl&q=wp7.`, { session: READER });
      expect(res.status).toBe(200);
      const page = ListTranslationsResponseSchema.parse(res.body).data;
      expect(page.items.map((row) => [row.key, row.shape, row.surface])).toEqual([
        ['wp7.cart.add', 'message', 'storefront'],
        ['wp7.cart.items', 'plural', 'storefront'],
        ['wp7.nav.home', 'message', 'storefront'],
      ]);
      expect(page.items[0]!.perLanguage['pl']!.effective).toEqual({ other: 'Dodaj do koszyka' });
    });

    it('serves an entry, and refuses a key the catalogue does not have', async () => {
      const ok = await call('GET', `${BASE}/translations/entry?surface=storefront&namespace=storefront&key=wp7.cart.items`, { session: READER });
      expect(ok.status).toBe(200);
      expect(ok.body['data'].perLanguage.pl.requiredCategories).toEqual(['one', 'few', 'many', 'other']);
      const missing = await call('PUT', `${BASE}/translations/override`, {
        session: WRITER,
        payload: { ...identity('wp7.no.such.key', 'pl'), forms: { other: 'x' } },
      });
      expect(missing.status).toBe(404);
    });
  });

  describe('delivery and revalidation (T071, T072)', () => {
    it('serves nothing before any override, with the resolved channel code', async () => {
      await clear();
      const res = await delivered(`language=pl&salesChannel=${codeA}`);
      expect(res.status).toBe(200);
      const data = StorefrontTranslationOverridesResponseSchema.parse(res.body).data;
      expect(data.entries).toEqual({});
      expect(data.channel).toBe(codeA);
      expect(data.language).toBe('pl');
    });

    it('posts the language tag on an instance write and serves the override on every channel', async () => {
      await put('wp7.cart.add', 'pl', { other: 'Do koszyka' });
      expect(storefront.revalidated).toEqual([['i18n:storefront:pl']]);
      for (const code of [codeA, codeB]) {
        const data = StorefrontTranslationOverridesResponseSchema.parse((await delivered(`language=pl&salesChannel=${code}`)).body).data;
        expect(data.entries['wp7.cart.add']).toBe('Do koszyka');
      }
    });

    it('posts only the channel tag on a channel write, and keeps the channel’s wording to its channel', async () => {
      await put('wp7.cart.add', 'pl', { other: 'Kup teraz' }, channelA);
      expect(storefront.revalidated).toEqual([[`i18n:storefront:pl:${codeA}`]]);
      const onA = StorefrontTranslationOverridesResponseSchema.parse((await delivered(`language=pl&salesChannel=${codeA}`)).body).data;
      const onB = StorefrontTranslationOverridesResponseSchema.parse(
        (await delivered('language=pl', { 'x-sales-channel': codeB })).body,
      ).data;
      expect(onA.entries['wp7.cart.add']).toBe('Kup teraz');
      expect(onB.entries['wp7.cart.add']).toBe('Do koszyka');
      expect(onB.channel).toBe(codeB);
    });

    it('expands a plural override to suffixed keys and serves only the language asked for', async () => {
      await put('wp7.cart.items', 'pl', {
        one: '{count} produkt',
        few: '{count} produkty',
        many: '{count} produktów',
        other: '{count} produktu',
      });
      const pl = StorefrontTranslationOverridesResponseSchema.parse((await delivered(`language=pl&salesChannel=${codeB}`)).body).data;
      expect(pl.entries['wp7.cart.items.few']).toBe('{count} produkty');
      expect(pl.entries['wp7.cart.items']).toBeUndefined();
      const en = StorefrontTranslationOverridesResponseSchema.parse((await delivered(`language=en&salesChannel=${codeB}`)).body).data;
      expect(en.entries).toEqual({});
    });

    it('never serves a platform override or a shipped default', async () => {
      const res = await call('PUT', `${BASE}/translations/override`, {
        session: WRITER,
        payload: {
          surface: 'platform',
          namespace: '_i18n',
          key: 'profile.changePassword',
          language: 'pl',
          salesChannelId: null,
          forms: { other: 'Zmień hasło teraz' },
        },
      });
      expect(res.status).toBe(200);
      const data = StorefrontTranslationOverridesResponseSchema.parse((await delivered(`language=pl&salesChannel=${codeB}`)).body).data;
      expect(Object.values(data.entries)).not.toContain('Zmień hasło teraz');
      expect(Object.keys(data.entries).sort()).toEqual([
        'wp7.cart.add',
        'wp7.cart.items.few',
        'wp7.cart.items.many',
        'wp7.cart.items.one',
        'wp7.cart.items.other',
      ]);
      // A platform write posts no storefront tag.
      expect(storefront.revalidated).toEqual([]);
    });

    it('answers a matching If-None-Match, weak or listed, with 304', async () => {
      const first = await delivered(`language=pl&salesChannel=${codeA}`);
      const etag = String(first.headers['etag']);
      expect(etag).toMatch(/^".+"$/);
      expect(String(first.headers['cache-control'])).toBe('public, max-age=60');
      for (const ifNoneMatch of [etag, `W/${etag}`, `"other", ${etag}`]) {
        const again = await delivered(`language=pl&salesChannel=${codeA}`, { 'if-none-match': ifNoneMatch });
        expect(again.status, ifNoneMatch).toBe(304);
      }
      const otherChannel = await delivered(`language=pl&salesChannel=${codeB}`, { 'if-none-match': etag });
      expect(otherChannel.status).toBe(200);
    });

    it('posts the language tag again when an instance override is reverted', async () => {
      const row = (await h.em().execute(
        `select "revision" from "translation_overrides" where "surface" = 'storefront' and "key" = 'wp7.cart.add' and "language" = 'pl' and "sales_channel_id" is null`,
      )) as Array<{ revision: number }>;
      const res = await call('DELETE', `${BASE}/translations/override`, {
        session: WRITER,
        payload: { ...identity('wp7.cart.add', 'pl'), revision: row[0]!.revision },
      });
      expect(res.status).toBe(204);
      expect(storefront.revalidated[0]).toEqual(['i18n:storefront:pl']);
      const onB = StorefrontTranslationOverridesResponseSchema.parse((await delivered(`language=pl&salesChannel=${codeB}`)).body).data;
      expect(onB.entries['wp7.cart.add']).toBeUndefined();
      const onA = StorefrontTranslationOverridesResponseSchema.parse((await delivered(`language=pl&salesChannel=${codeA}`)).body).data;
      expect(onA.entries['wp7.cart.add']).toBe('Kup teraz');
    });
  });

  describe('channel resolution on the delivery route (T071, Principle XII)', () => {
    it('refuses an unknown channel as the middleware does', async () => {
      const res = await delivered('language=pl&salesChannel=wp7-no-such-channel');
      expect(res.status).toBe(400);
      expect(res.body['error']?.code).toBe('UNKNOWN_SALES_CHANNEL');
    });

    it('serves a sign-in-only channel its own wording anonymously, and never another channel’s', async () => {
      // The route is open (ruling on #2449): it skips the channel access check, so anyone may
      // name any active channel — accepted, interface wording is not protected content. What
      // still holds is that the answer is the named (resolved) channel's wording and no other's.
      await put('wp7.nav.home', 'pl', { other: 'Panel B2B' }, channelClosed);
      const closed = await delivered(`language=pl&salesChannel=${codeClosed}`);
      expect(closed.status, JSON.stringify(closed.body)).toBe(200);
      const onClosed = StorefrontTranslationOverridesResponseSchema.parse(closed.body).data;
      expect(onClosed.channel).toBe(codeClosed);
      expect(onClosed.entries['wp7.nav.home']).toBe('Panel B2B');
      // Channel A's wording of the same surface stays on A.
      expect(onClosed.entries['wp7.cart.add']).not.toBe('Kup teraz');
      const viaHeader = StorefrontTranslationOverridesResponseSchema.parse(
        (await delivered('language=pl', { 'x-sales-channel': codeClosed })).body,
      ).data;
      expect(viaHeader.channel).toBe(codeClosed);
      expect(viaHeader.entries['wp7.nav.home']).toBe('Panel B2B');
      // …and the sign-in channel's wording never reaches an open channel.
      const onA = StorefrontTranslationOverridesResponseSchema.parse((await delivered(`language=pl&salesChannel=${codeA}`)).body).data;
      expect(onA.entries['wp7.nav.home']).toBeUndefined();
      await h.em().execute(
        `delete from "translation_overrides" where "surface" = 'storefront' and "key" = 'wp7.nav.home' and "sales_channel_id" = ?`,
        [channelClosed],
      );
    });

    it('answers a disabled language with no entries', async () => {
      const res = await delivered(`language=xx&salesChannel=${codeA}`);
      expect(res.status).toBe(200);
      expect(StorefrontTranslationOverridesResponseSchema.parse(res.body).data.entries).toEqual({});
    });

    it('refuses a malformed language', async () => {
      expect((await delivered(`language=pl-PL&salesChannel=${codeA}`)).status).toBe(400);
    });
  });

  describe('status after the catalogue moves (T074, FR-041)', () => {
    it('orphans an override whose key left the catalogue, and marks a moved base', async () => {
      await put('wp7.nav.home', 'pl', { other: 'Start' });
      storefront.catalogue = {
        hash: 'd'.repeat(64),
        locales: {
          'en-US': { 'wp7.cart.add': 'Add to basket', 'wp7.cart.items.one': '{count} item', 'wp7.cart.items.other': '{count} items' },
          'pl-PL': { 'wp7.cart.add': 'Dodaj do koszyka', 'wp7.cart.items.one': '{count} pozycja', 'wp7.cart.items.other': '{count} pozycji' },
        },
      };
      const res = await call('POST', `${BASE}/translations/storefront-catalogue/refresh`, { session: WRITER });
      expect(res.status).toBe(200);
      const rows = (await h.em().execute(
        `select "key", "status" from "translation_overrides" where "surface" = 'storefront' and "key" like 'wp7.%' and "sales_channel_id" is null order by "key"`,
      )) as Array<{ key: string; status: string }>;
      expect(rows).toEqual([
        { key: 'wp7.cart.items', status: 'base_changed' },
        { key: 'wp7.nav.home', status: 'orphaned' },
      ]);
      const data = StorefrontTranslationOverridesResponseSchema.parse((await delivered(`language=pl&salesChannel=${codeB}`)).body).data;
      expect(data.entries['wp7.nav.home']).toBeUndefined();
      expect(storefront.revalidated.flat()).toContain('i18n:storefront:pl');
    });
  });

  describe('the CSV export and import of storefront texts (spec 206 WP-9, once WP-7 serves the surface)', () => {
    it('exports the storefront rows and imports them back as storefront overrides, posting the cache tags', async () => {
      await clear();
      storefront.catalogue = CATALOGUE;
      const refreshed = await call('POST', `${BASE}/translations/storefront-catalogue/refresh`, { session: WRITER });
      expect(refreshed.status).toBe(200);

      const exported = await h.app.inject({
        method: 'GET',
        url: `${BASE}/translations/export.csv?languages=pl&surface=storefront`,
        cookies: { b2b_session: READER },
      });
      expect(exported.statusCode, exported.body).toBe(200);
      const rows = parseCsv(exported.body);
      const header = rows[0]!;
      const at = (column: string) => header.indexOf(column);
      const add = rows.find((row) => row[at('key')] === 'wp7.cart.add')!;
      expect([add[at('surface')], add[at('namespace')], add[at('reference')]]).toEqual(['storefront', 'storefront', 'Add to cart']);
      expect(rows.slice(1).every((row) => row[at('surface')] === 'storefront')).toBe(true);

      const cells = (fields: Record<string, string>): string[] => {
        const row: Record<string, string> = { surface: 'storefront', namespace: 'storefront', language: 'pl', channel: '', revision: '', ...fields };
        return TRANSLATION_CSV_COLUMNS.map((column) => row[column] ?? '');
      };
      const file = serializeCsv([
        [...TRANSLATION_CSV_COLUMNS],
        cells({ key: 'wp7.cart.add', form: 'other', override: 'Do koszyka' }),
        cells({ key: 'wp7.nav.home', form: 'other', override: 'Start', channel: channelA }),
      ]);
      storefront.revalidated.length = 0;
      const imported = await h.app.inject({
        method: 'POST',
        url: `${BASE}/translations/import?dryRun=false`,
        cookies: { b2b_session: WRITER },
        payload: file,
        headers: { 'content-type': 'text/csv' },
      });
      expect(imported.statusCode, imported.body).toBe(200);
      expect((imported.json() as { data: { overridesChanged: number; findings: unknown[] } }).data).toMatchObject({
        overridesChanged: 2,
        findings: [],
      });
      const stored = (await h.em().execute(
        `select "surface", "namespace", "key", "sales_channel_id" from "translation_overrides" where "key" like 'wp7.%' order by "key"`,
      )) as Array<{ surface: string; namespace: string; key: string; sales_channel_id: string | null }>;
      expect(stored).toEqual([
        { surface: 'storefront', namespace: 'storefront', key: 'wp7.cart.add', sales_channel_id: null },
        { surface: 'storefront', namespace: 'storefront', key: 'wp7.nav.home', sales_channel_id: channelA },
      ]);
      expect(storefront.revalidated.flat()).toContain('i18n:storefront:pl');
      await clear();
    });
  });
});
