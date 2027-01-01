import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` PR-1 review (#2706) — the rule API cases the review found: a bulk
 * enable that would close a loop, a source whose normalised form outgrows its column, the stored
 * target, flattening a keep-the-rest prefix, and the not-found entry a rule names.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';

describe('url_redirects rule API — review fixes (#2706)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  const tag = randomUUID().slice(0, 8);

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const create = (source: string, target: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source, target, ...extra },
    });

  it('refuses a bulk enable that would close a loop (item 1)', async () => {
    const a = await create(`/loop-a-${tag}`, { kind: 'path', path: `/loop-b-${tag}` }, { enabled: false });
    expect(a.statusCode, a.body).toBe(201);
    const b = await create(`/loop-b-${tag}`, { kind: 'path', path: `/loop-a-${tag}` });
    expect(b.statusCode, b.body).toBe(201);
    const aId = (a.json() as { data: { id: string } }).data.id;
    const bulk = await h.app.inject({ method: 'POST', url: `${BASE}/rules/bulk`, cookies: ADMIN, payload: { ids: [aId], action: 'enable' } });
    expect(bulk.statusCode, bulk.body).toBe(409);
    expect((bulk.json() as { error: { code: string } }).error.code).toBe('URL_REDIRECT_LOOP');
    const after = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${aId}`, cookies: ADMIN });
    expect((after.json() as { data: { enabled: boolean } }).data.enabled).toBe(false);
  });

  it('answers 422, not 500, for a source whose normalised form outgrows its column (item 2)', async () => {
    const res = await create(`/${'\u017C'.repeat(700)}`, { kind: 'path', path: `/n-${tag}` });
    expect(res.statusCode, res.body).toBe(422);
    expect((res.json() as { error: { code: string } }).error.code).toBe('URL_REDIRECT_SOURCE_INVALID');
    const query = await create(`/q-${tag}?x=${'\u017C'.repeat(300)}`, { kind: 'path', path: `/n-${tag}` }, { queryHandling: 'match' });
    expect(query.statusCode, query.body).toBe(422);
  });

  it('stores the target path trimmed (item 3)', async () => {
    const res = await create(`/trim-${tag}`, { kind: 'path', path: `  /trimmed-${tag} ` });
    expect(res.statusCode, res.body).toBe(201);
    expect((res.json() as { data: { target: { path: string } } }).data.target.path).toBe(`/trimmed-${tag}`);
  });

  it('flattens through a keep-the-rest prefix with the rest kept, and refuses an exact hop as unflattenable (item 4, N2)', async () => {
    const downstream = await create(`/mid-${tag}`, { kind: 'path', path: `/end-${tag}`, keepRemainder: true }, { matchType: 'prefix' });
    expect(downstream.statusCode, downstream.body).toBe(201);
    const upstream = await create(`/old-${tag}`, { kind: 'path', path: `/mid-${tag}`, keepRemainder: true }, { matchType: 'prefix', flattenChains: true });
    expect(upstream.statusCode, upstream.body).toBe(201);
    expect((upstream.json() as { data: { target: unknown } }).data.target).toEqual({ kind: 'path', path: `/end-${tag}`, keepRemainder: true });

    const exact = await create(`/x-mid-${tag}`, { kind: 'path', path: `/x-end-${tag}` });
    expect(exact.statusCode, exact.body).toBe(201);
    // The bare `/x-old` would take two hops, and flattening would break every `/x-old/…` (review N2).
    const keep = await create(`/x-old-${tag}`, { kind: 'path', path: `/x-mid-${tag}`, keepRemainder: true }, { matchType: 'prefix' });
    expect(keep.statusCode, keep.body).toBe(409);
    expect((keep.json() as { error: unknown }).error).toMatchObject({ code: 'URL_REDIRECT_CHAIN', details: { unflattenable: 'keep_remainder' } });
  });

  it('refuses a rule naming a not-found entry that does not exist, with 400 since T137 (nit)', async () => {
    const res = await create(`/nf-${tag}`, { kind: 'path', path: `/n-${tag}` }, { notFoundEntryId: randomUUID() });
    expect(res.statusCode, res.body).toBe(400);
    expect((res.json() as { error: { code: string; details: { field: string } } }).error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { field: 'notFoundEntryId' },
    });
  });
});
