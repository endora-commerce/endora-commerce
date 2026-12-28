import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSET_QR_CODE_HEADER,
  assetAccessCountsSchema,
  assetQrCodeStateSchema,
  isAssetQrCodeShaped,
  type AssetQrCodeState,
} from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { useTemporaryAssetStore } from '../../helpers/crm-attachment-upload.js';
import {
  ADMIN,
  createAssetsReader,
  forgetAssets,
  pdfBytes,
  replaceAsset,
  runName,
  uploadAsset,
} from '../../helpers/asset-replace-fixtures.js';
import { AssetAccessCounter } from '../../../../packages/modules/assets_library/src/backend/services/asset-access-counter.js';

/**
 * The QR code of an asset and its access counts (`specs/225-asset-qr-codes/`), over a real server
 * and database. `fetch` is a stub: the check before a print opens no socket here.
 */
const SHOP = 'https://shop.example';

describe('an asset’s QR code', () => {
  let h: BackendServerHandle;
  let store: Awaited<ReturnType<typeof useTemporaryAssetStore>>;
  let reader: Awaited<ReturnType<typeof createAssetsReader>>;
  const created: string[] = [];
  const fetchSpy = vi.fn<typeof fetch>();

  beforeAll(async () => {
    h = await setupBackendServer();
    store = await useTemporaryAssetStore(h);
    reader = await createAssetsReader(h);
  }, 120_000);

  afterAll(async () => {
    await forgetAssets(h, created);
    await reader.undo();
    await store.undo();
    await teardownBackendServer(h);
  });

  const settings = (method: 'PUT' | 'DELETE', payload?: Record<string, unknown>) =>
    h.app.inject({
      method,
      url: `/api/v1/admin/settings/sales_channels.storefront_url/${
        method === 'PUT' ? 'value' : 'values?salesChannelCodes=default'
      }`,
      cookies: ADMIN,
      ...(payload ? { payload } : {}),
    });

  beforeEach(async () => {
    vi.stubEnv('STOREFRONT_BASE_URL', '');
    fetchSpy.mockReset();
    vi.stubGlobal('fetch', fetchSpy);
    const put = await settings('PUT', { scope: 'subset', salesChannelCodes: ['default'], value: `${SHOP}/` });
    expect(put.statusCode, put.body).toBe(200);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await settings('DELETE');
  });

  async function asset(visibility: 'public' | 'private' = 'public') {
    const a = await uploadAsset(
      h,
      { filename: `${runName()}.pdf`, mime: 'application/pdf', value: pdfBytes(runName()) },
      { visibility },
    );
    created.push(a.id);
    return a.id;
  }

  const admin = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, payload?: object, cookies = ADMIN) =>
    h.app.inject({ method, url: `/api/v1/admin/assets/${path}`, cookies, ...(payload ? { payload } : {}) });

  async function makeCode(id: string): Promise<AssetQrCodeState & { code: string }> {
    const r = await admin('POST', `${id}/qr-code`);
    expect(r.statusCode, r.body).toBe(200);
    return assetQrCodeStateSchema.parse(r.json().data) as AssetQrCodeState & { code: string };
  }

  const scan = (code: string, query = '') =>
    h.app.inject({ method: 'GET', url: `/api/v1/storefront/asset-codes/${code}${query}` });

  async function counts(id: string) {
    await h.assetsLibrary.counter.writeNow();
    const r = await admin('GET', `${id}/access-counts`);
    expect(r.statusCode, r.body).toBe(200);
    return assetAccessCountsSchema.parse(r.json().data);
  }

  it('is made once, with the address of the channel’s shop, and recorded once', async () => {
    const id = await asset();
    expect((await admin('GET', `${id}/qr-code`)).json().data.code).toBeNull();
    const state = await makeCode(id);
    expect(isAssetQrCodeShaped(state.code)).toBe(true);
    const main = state.addresses.find((address) => address.systemDefault)!;
    expect(main.url).toBe(`${SHOP}/q/${state.code}`);
    // Two at once, and again: the same code.
    const again = await Promise.all([makeCode(id), makeCode(id)]);
    expect(again.map((each) => each.code)).toEqual([state.code, state.code]);
    const entries = await h.em().fork().find(AuditLogEntry, { objectId: id, action: 'asset.qr_code_create' });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.stateAfter).toMatchObject({ qrCode: state.code });
  });

  it('ends with one code when two administrators make the first one at once', async () => {
    const id = await asset();
    // Held from here, so that both requests are under way and wait before either can finish.
    const both = await h.em().fork().transactional(async (em) => {
      await em.execute('select 1 from assets where id = ? for update', [id]);
      const requests = [makeCode(id), makeCode(id)];
      await vi.waitFor(
        async () => {
          const [row] = await h.em().fork().execute<Array<{ n: number }>>(
            `select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock' and query like '%assets%'`,
          );
          expect(row!.n).toBe(2);
        },
        { timeout: 10_000, interval: 50 },
      );
      return requests;
    }).then((requests) => Promise.all(requests));
    expect(both[0]!.code).toBe(both[1]!.code);
    const entries = await h.em().fork().find(AuditLogEntry, { objectId: id, action: 'asset.qr_code_create' });
    expect(entries).toHaveLength(1);
  });

  it('keeps leading to the file after a replacement, a rename, a permalink and its change', async () => {
    const id = await asset();
    const { code } = await makeCode(id);
    const target = async () => {
      const r = await scan(code);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      return new URL(r.json().data.url as string);
    };
    const first = await target();
    expect(first.pathname).toBe(`/assets/file/${id}`);
    const next = pdfBytes(`next ${runName()}`);
    expect((await replaceAsset(h, id, { filename: 'n.pdf', mime: 'application/pdf', value: next })).statusCode).toBe(200);
    expect((await admin('PATCH', id, { filename: 'renamed.pdf' })).statusCode).toBe(200);
    for (const permalink of [`${runName()}.pdf`, `${runName()}.pdf`]) {
      expect((await admin('PUT', `${id}/permalink`, { permalink, confirmReuse: true })).statusCode).toBe(200);
    }
    const after = await target();
    expect(after.searchParams.get('v')).not.toBe(first.searchParams.get('v'));
    const served = await h.app.inject({ method: 'GET', url: `${after.pathname}${after.search}` });
    expect(served.statusCode).toBe(200);
    expect(served.rawPayload.equals(next)).toBe(true);
    expect((await admin('GET', `${id}/qr-code`)).json().data.code).toBe(code);
  });

  it('answers the same for a private file, a deleted one and a code never issued, and opens again', async () => {
    const id = await asset();
    const { code } = await makeCode(id);
    const seen = (r: Awaited<ReturnType<typeof scan>>) => ({
      status: r.statusCode,
      error: { ...r.json().error, requestId: undefined, traceId: undefined },
      cache: r.headers['cache-control'],
    });
    const never = seen(await scan('zzzzzzzzzzzz'));
    expect(never).toMatchObject({ status: 404, error: { code: 'ASSET_NOT_FOUND' }, cache: 'no-store' });
    expect(seen(await scan('not-a-code'))).toEqual(never);

    expect((await admin('PATCH', id, { visibility: 'private' })).statusCode).toBe(200);
    expect(seen(await scan(code))).toEqual(never);
    expect((await admin('PATCH', id, { visibility: 'public' })).statusCode).toBe(200);
    expect((await scan(code)).statusCode).toBe(200);

    expect((await admin('DELETE', id)).statusCode).toBeLessThan(300);
    expect(seen(await scan(code))).toEqual(never);
    expect((await admin('POST', `${id}/restore`)).statusCode).toBeLessThan(300);
    expect((await scan(code)).statusCode).toBe(200);
    // Two scans that led to the file; the ones that did not are not openings.
    expect((await counts(id)).totals.qr).toBe(2);
  });

  it('is refused for a private file, and for an operator who may only browse', async () => {
    const hidden = await asset('private');
    const refused = await admin('POST', `${hidden}/qr-code`);
    expect([refused.statusCode, refused.json().error.code]).toEqual([409, 'ASSET_QR_CODE_NOT_PUBLIC']);
    const id = await asset();
    expect((await admin('POST', `${id}/qr-code`, undefined, reader.cookies)).statusCode).toBe(403);
    const { code, addresses } = await makeCode(id);
    const read = await admin('GET', `${id}/qr-code`, undefined, reader.cookies);
    expect(read.json().data.code).toBe(code);
    const image = `${id}/qr-code/image?channelId=${addresses[0]!.channelId}&format=svg`;
    expect((await admin('GET', image, undefined, reader.cookies)).statusCode).toBe(200);
    expect((await admin('GET', `${id}/access-counts`, undefined, reader.cookies)).statusCode).toBe(200);
    expect((await admin('GET', `${randomUUID()}/qr-code`)).statusCode).toBe(404);
  });

  it('draws the image as SVG and PNG, and refuses what it cannot print', async () => {
    const id = await asset();
    const channelId = ((await admin('GET', `${id}/qr-code`)).json().data as AssetQrCodeState).addresses[0]!.channelId;
    const none = await admin('GET', `${id}/qr-code/image?channelId=${channelId}&format=svg`);
    expect([none.statusCode, none.json().error.code]).toEqual([404, 'ASSET_QR_CODE_NOT_FOUND']);
    const { code } = await makeCode(id);
    const svg = await admin('GET', `${id}/qr-code/image?channelId=${channelId}&format=svg`);
    expect(svg.headers['content-type']).toContain('image/svg+xml');
    expect(svg.headers['content-disposition']).toBe(`attachment; filename="qr-${code}.svg"`);
    const png = await admin('GET', `${id}/qr-code/image?channelId=${channelId}&format=png`);
    expect(png.rawPayload.subarray(1, 4).toString()).toBe('PNG');
    expect((await admin('GET', `${id}/qr-code/image?channelId=${channelId}&format=gif`)).statusCode).toBe(400);
    await settings('DELETE');
    const unprinted = await admin('GET', `${id}/qr-code/image?channelId=${channelId}&format=svg`);
    expect([unprinted.statusCode, unprinted.json().error.code]).toEqual([409, 'ASSET_QR_CODE_NO_SHOP_ADDRESS']);
  });

  it('asks only the channel’s configured shop before a print, and says what it answered', async () => {
    const id = await asset();
    const { code, addresses } = await makeCode(id);
    const channelId = addresses.find((address) => address.systemDefault)!.channelId;
    fetchSpy.mockResolvedValue(new Response(null, { status: 302, headers: { [ASSET_QR_CODE_HEADER]: code } }));
    const good = await admin('POST', `${id}/qr-code/check`, { channelId });
    expect(good.json()).toEqual({ data: { result: 'opens' } });
    expect(fetchSpy.mock.calls.map(([url, init]) => [String(url), init?.method, init?.redirect])).toEqual([
      [`${SHOP}/q/${code}`, 'HEAD', 'manual'],
    ]);
    // The answer of an address holds for a minute: the shop is not asked again.
    expect((await admin('POST', `${id}/qr-code/check`, { channelId })).json().data.result).toBe('opens');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const other = await asset();
    await makeCode(other);
    fetchSpy.mockResolvedValue(new Response('<html/>', { status: 200 }));
    expect((await admin('POST', `${other}/qr-code/check`, { channelId })).json().data.result).toBe('not_served');
  });
});

describe('an asset’s access counts', () => {
  let h: BackendServerHandle;
  let store: Awaited<ReturnType<typeof useTemporaryAssetStore>>;
  const created: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    store = await useTemporaryAssetStore(h);
  }, 120_000);

  afterAll(async () => {
    await forgetAssets(h, created);
    await store.undo();
    await teardownBackendServer(h);
  });

  async function codedAsset(server: BackendServerHandle = h) {
    const a = await uploadAsset(
      server,
      { filename: `${runName()}.pdf`, mime: 'application/pdf', value: pdfBytes(runName()) },
      { visibility: 'public' },
    );
    created.push(a.id);
    const r = await server.app.inject({ method: 'POST', url: `/api/v1/admin/assets/${a.id}/qr-code`, cookies: ADMIN });
    return { id: a.id, code: r.json().data.code as string };
  }

  async function counts(id: string) {
    await h.assetsLibrary.counter.writeNow();
    const r = await h.app.inject({ method: 'GET', url: `/api/v1/admin/assets/${id}/access-counts`, cookies: ADMIN });
    return assetAccessCountsSchema.parse(r.json().data);
  }

  it('counts a scan once, although the file it leads to is served by the same server', async () => {
    const { id, code } = await codedAsset();
    const scanned = await h.app.inject({ method: 'GET', url: `/api/v1/storefront/asset-codes/${code}` });
    const target = new URL(scanned.json().data.url as string);
    expect((await h.app.inject({ method: 'GET', url: `${target.pathname}${target.search}` })).statusCode).toBe(200);
    const read = await counts(id);
    expect(read.totals).toEqual({ qr: 1, direct: 0 });
    expect(read.days).toHaveLength(30);
    expect(read.days.at(-1)).toMatchObject({ qr: 1, direct: 0 });
    expect(read.firstDay).toBe(read.days.at(-1)!.day);
    expect(read.directCoverage).toBe('all');
  });

  it('counts the direct link, and not HEAD on either address', async () => {
    const { id, code } = await codedAsset();
    expect((await h.app.inject({ method: 'GET', url: `/assets/file/${id}` })).statusCode).toBe(200);
    expect((await h.app.inject({ method: 'HEAD', url: `/assets/file/${id}` })).statusCode).toBe(200);
    expect((await h.app.inject({ method: 'HEAD', url: `/api/v1/storefront/asset-codes/${code}` })).statusCode).toBe(200);
    expect(
      (await h.app.inject({ method: 'GET', url: `/api/v1/storefront/asset-codes/${code}?count=0` })).statusCode,
    ).toBe(200);
    expect((await counts(id)).totals).toEqual({ qr: 0, direct: 1 });
  });

  it('adds what several processes write at once', async () => {
    const { id } = await codedAsset();
    const counters = Array.from(
      { length: 6 },
      () =>
        new AssetAccessCounter({ emFactory: () => h.em(), timeZone: async () => 'UTC', log: { warn: () => undefined } }),
    );
    for (const counter of counters) for (let i = 0; i < 10; i += 1) counter.record(id, i % 2 === 0 ? 'qr' : 'direct');
    await Promise.all(counters.map((counter) => counter.close()));
    expect((await counts(id)).totals).toEqual({ qr: 30, direct: 30 });
  });

  it('go with the file when it is purged, and an opening counted later is left out', async () => {
    const { id, code } = await codedAsset();
    await h.app.inject({ method: 'GET', url: `/api/v1/storefront/asset-codes/${code}` });
    await h.assetsLibrary.counter.writeNow();
    const left = async () =>
      h.em().getConnection().execute<Array<{ n: number }>>(
        `select (select count(*) from asset_qr_codes where asset_id = ?)::int
              + (select count(*) from asset_access_days where asset_id = ?)::int as n`,
        [id, id],
      );
    expect(await left()).toEqual([{ n: 2 }]);
    await forgetAssets(h, [id]);
    h.assetsLibrary.counter.record(id, 'qr');
    await h.assetsLibrary.counter.writeNow();
    expect(await left()).toEqual([{ n: 0 }]);
  });

  it('are written when the server stops', async () => {
    // The composed server closes its ORM in the same shutdown: the count must reach it first.
    const own = await setupBackendServer();
    const ownStore = await useTemporaryAssetStore(own);
    const { id, code } = await codedAsset(own);
    const scanned = await own.app.inject({ method: 'GET', url: `/api/v1/storefront/asset-codes/${code}` });
    expect(scanned.statusCode, scanned.body).toBe(200);
    await ownStore.undo();
    await teardownBackendServer(own);
    // Another server reads: only what the stopped one wrote is there.
    const written = await h.em().getConnection().execute<Array<{ kind: string; count: string }>>(
      'select kind, count::text as count from asset_access_days where asset_id = ?',
      [id],
    );
    expect(written).toEqual([{ kind: 'qr', count: '1' }]);
  }, 120_000);

  it('hold a file, a day, a kind and a number, and nothing else', async () => {
    const columns = await h.em().getConnection().execute<Array<{ column_name: string }>>(
      `select column_name from information_schema.columns where table_name = 'asset_access_days' order by 1`,
    );
    expect(columns.map((column) => column.column_name)).toEqual(['asset_id', 'count', 'day', 'kind']);
  });
});
