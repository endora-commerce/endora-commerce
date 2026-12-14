import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FeedArtefact, FeedRun, FeedTemplate } from '../../helpers/package-entities.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import {
  setupCatalogVisibilityFixture,
  type CatalogVisibilityFixture,
} from '../../helpers/catalog-visibility-fixture.js';
import { ADMIN, call, roleWith, scopePort, type TestRole } from '../product_visibility_rules/fixtures.js';

/**
 * `specs/202-product-visibility-rules/` T164 (FR-109, D31, SC-003, FR-073, TM-22; US5-38 – US5-41) — a
 * feed's and a run's recorded counts are withheld from a restricted administrator.
 *
 * A feed with a published file and two finished runs (one `failed` with `skip_threshold_exceeded`,
 * whose detail states two counts) is read through every admin route that carries the counts: the
 * feed list, the feed detail (with its `lastRun`), `PATCH`, the token revoke, the runs list and the
 * run detail. A restricted administrator (a role mapped to a category, or fail-closed) gets every
 * count as `null` and `countsWithheld: true`; everything else in the answer is as an unrestricted
 * administrator's. Unrestricted administrators, and everyone while the module is off, get the counts
 * and no `countsWithheld`. A failure to read the administrator's visibility answers `5xx`.
 */

const FEEDS = '/api/v1/admin/product-feeds';
const MODULE = 'product_visibility_rules';
const FEED_PERMISSIONS = ['product_feeds:read', 'product_feeds:write'] as const;

type Json = Record<string, unknown>;

interface Answer {
  status: number;
  raw: string;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it
}

const RUN_COUNTS = ['consideredCount', 'emittedCount', 'skippedCount', 'warningCount', 'issueOverflow'] as const;
const SUMMARY_COUNTS = ['emittedCount', 'skippedCount', 'warningCount'] as const;

describe('product feeds — run counts withheld from a restricted administrator (spec 202 T164)', () => {
  let h: BackendServerHandle;
  let fx: CatalogVisibilityFixture;
  let domestic: TestRole;
  let failClosed: TestRole;
  let unrestricted: TestRole;
  let mappedUnrestricted: TestRole;
  let feedId: string;
  let okRunId: string;
  let failedRunId: string;

  const send = async (method: 'GET' | 'POST' | 'PATCH', url: string, cookies: Record<string, string>, payload?: unknown): Promise<Answer> => {
    const res = await h.app.inject({ method, url, cookies, ...(payload !== undefined ? { payload: payload as never } : {}) });
    const json = String(res.headers['content-type'] ?? '').includes('application/json');
    return { status: res.statusCode, raw: res.body, body: json && res.body ? JSON.parse(res.body) : null };
  };

  /** The four read routes, as one object per caller; `PATCH` and revoke are checked on their own. */
  const reads = async (cookies: Record<string, string>) => {
    const list = await send('GET', `${FEEDS}?limit=200`, cookies);
    const detail = await send('GET', `${FEEDS}/${feedId}`, cookies);
    const runs = await send('GET', `${FEEDS}/${feedId}/runs`, cookies);
    const run = await send('GET', `${FEEDS}/${feedId}/runs/${okRunId}`, cookies);
    const failed = await send('GET', `${FEEDS}/${feedId}/runs/${failedRunId}`, cookies);
    for (const res of [list, detail, runs, run, failed]) expect(res.status, res.raw).toBe(200);
    return {
      listed: (list.body.data as Json[]).find((f) => f['id'] === feedId)!,
      detail: detail.body.data as Json,
      runs: runs.body.data as Json[],
      run: run.body.data as Json,
      failed: failed.body.data as Json,
    };
  };

  /** A feed answer with what may legitimately differ between callers removed: the token view. */
  const withoutToken = (feed: Json) => {
    const { token: _token, ...rest } = feed;
    return rest;
  };

  /** What a restricted caller's answer must be, derived from the platform administrator's. */
  const withheldFeed = (feed: Json): Json => ({
    ...withoutToken(feed),
    publishedItemCount: null,
    lastRun: feed['lastRun'] === null ? null : withheldSummary(feed['lastRun'] as Json),
    countsWithheld: true,
  });
  const withheldSummary = (summary: Json): Json => ({
    ...summary,
    ...Object.fromEntries(SUMMARY_COUNTS.map((k) => [k, null])),
    countsWithheld: true,
  });
  const withheldRun = (run: Json): Json => ({
    ...run,
    ...Object.fromEntries(RUN_COUNTS.map((k) => [k, null])),
    ...(run['failureCode'] === 'skip_threshold_exceeded' ? { failureDetail: null } : {}),
    artefact: run['artefact'] === null ? null : { ...(run['artefact'] as Json), itemCount: null, byteSize: null },
    countsWithheld: true,
  });

  const restricted = () =>
    [
      ['a role mapped to a category', domestic],
      ['a fail-closed role', failClosed],
    ] as const;

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupCatalogVisibilityFixture(h);
    const em = h.em();

    domestic = await roleWith(h, FEED_PERMISSIONS, 'pvr_cnt_dom');
    const mapped = await call(h, 'PUT', `/role-mappings/${domestic.roleId}`, { payload: { target: { kind: 'category', categoryId: fx.categoryId } } });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    failClosed = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle'], 'pvr_cnt_fc');
    unrestricted = await roleWith(h, FEED_PERMISSIONS, 'pvr_cnt_plain');
    mappedUnrestricted = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle'], 'pvr_cnt_unr');
    const unrestrictedMapping = await call(h, 'PUT', `/role-mappings/${mappedUnrestricted.roleId}`, { payload: { target: { kind: 'unrestricted' } } });
    expect(unrestrictedMapping.status, JSON.stringify(unrestrictedMapping.body)).toBe(200);

    const stamp = randomUUID().slice(0, 8);
    const templateId = (await em.findOneOrFail(FeedTemplate, { systemCode: 'google_merchant_v1' })).id;
    const created = await h.app.inject({
      method: 'POST',
      url: FEEDS,
      cookies: ADMIN,
      payload: {
        name: 'PVR counts feed',
        slug: `pvr-counts-${stamp}`,
        feedTemplateId: templateId,
        salesChannelId: fx.f.channels.CH1.id,
        languageCode: 'pl-PL',
        currencyCode: 'PLN',
        pricePresentation: 'net',
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    feedId = (created.json() as { data: { feed: { id: string } } }).data.feed.id;

    // The failed run is older; the published run is the feed's last.
    const failed = em.create(FeedRun, {
      productFeedId: feedId,
      trigger: 'manual',
      status: 'failed',
      failureCode: 'skip_threshold_exceeded',
      failureDetail: '4 of 7 items were skipped.',
      consideredCount: 7,
      emittedCount: 3,
      skippedCount: 4,
      warningCount: 0,
      issueOverflow: false,
      startedAt: new Date('2026-12-13T08:00:00.000Z'),
      finishedAt: new Date('2026-12-13T08:01:00.000Z'),
      createdAt: new Date('2026-12-13T08:00:00.000Z'),
    } as never) as unknown as { id: string };
    const ok = em.create(FeedRun, {
      productFeedId: feedId,
      trigger: 'manual',
      status: 'completed_with_warnings',
      consideredCount: 9,
      emittedCount: 8,
      skippedCount: 1,
      warningCount: 2,
      issueOverflow: true,
      startedAt: new Date('2026-12-14T08:00:00.000Z'),
      finishedAt: new Date('2026-12-14T08:01:00.000Z'),
      createdAt: new Date('2026-12-14T08:00:00.000Z'),
    } as never) as unknown as { id: string; artefactId: string | null };
    await em.flush();
    failedRunId = failed.id;
    okRunId = ok.id;
    const artefact = em.create(FeedArtefact, {
      productFeedId: feedId,
      feedRunId: okRunId,
      storageBackend: 'local',
      storageLocator: `counts-${stamp}.xml`,
      contentType: 'application/xml',
      byteSize: 2048,
      itemCount: 8,
    } as never) as unknown as { id: string };
    await em.flush();
    await em.getConnection().execute(`update "product_feed_runs" set "artefact_id" = ? where "id" = ?`, [artefact.id, okRunId]);
    await em.getConnection().execute(`update "product_feeds" set "published_artefact_id" = ?, "last_run_id" = ? where "id" = ?`, [artefact.id, okRunId, feedId]);
  }, 5 * 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    if (h) {
      await fx?.teardown();
      await teardownBackendServer(h);
    }
  });

  it('fixture: the platform administrator gets every count, and no countsWithheld', async () => {
    const admin = await reads(ADMIN);
    expect(admin.detail).toMatchObject({ publishedItemCount: 8, lastRun: { id: okRunId, emittedCount: 8, skippedCount: 1, warningCount: 2 } });
    expect(admin.run).toMatchObject({ consideredCount: 9, issueOverflow: true, artefact: { itemCount: 8, byteSize: 2048 } });
    expect(admin.failed).toMatchObject({ failureCode: 'skip_threshold_exceeded', failureDetail: '4 of 7 items were skipped.' });
    expect(JSON.stringify(admin)).not.toContain('countsWithheld');
  });

  describe('US5-39 — the reads', () => {
    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: every count is null and marked, everything else is as the platform administrator’s', async (who, role) => {
      const admin = await reads(ADMIN);
      const own = await reads(role().cookies);
      expect(withoutToken(own.listed), who).toEqual(withheldFeed(admin.listed));
      expect(withoutToken(own.detail), who).toEqual(withheldFeed(admin.detail));
      expect(own.runs, who).toEqual(admin.runs.map(withheldRun));
      expect(own.run, who).toEqual(withheldRun(admin.run));
      expect(own.failed, who).toEqual(withheldRun(admin.failed));
      // The counts appear nowhere in the bodies.
      expect(JSON.stringify(own), who).not.toContain('items were skipped');
    });
  });

  describe('US5-40 — edit and revoke answer the feed with its counts withheld', () => {
    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: PATCH and revoke', async (who, role) => {
      const patched = await send('PATCH', `${FEEDS}/${feedId}`, role().cookies, { name: `PVR counts ${who}` });
      expect(patched.status, patched.raw).toBe(200);
      expect(patched.body.data, who).toMatchObject({ publishedItemCount: null, countsWithheld: true, lastRun: { emittedCount: null, countsWithheld: true } });
      const revoked = await send('POST', `${FEEDS}/${feedId}/token/revoke`, role().cookies);
      expect(revoked.status, revoked.raw).toBe(200);
      expect(revoked.body.data, who).toMatchObject({ publishedItemCount: null, countsWithheld: true, lastRun: { skippedCount: null, countsWithheld: true } });
    });

    it('the platform administrator’s PATCH answers the counts (pin)', async () => {
      const patched = await send('PATCH', `${FEEDS}/${feedId}`, ADMIN, { name: 'PVR counts feed' });
      expect(patched.status, patched.raw).toBe(200);
      expect(patched.body.data).toMatchObject({ publishedItemCount: 8, lastRun: { emittedCount: 8 } });
      expect(patched.body.data).not.toHaveProperty('countsWithheld');
    });
  });

  describe('SC-003 — unrestricted callers and the module off: today’s answers', () => {
    it.each([
      ['an unmapped role that is not fail-closed', () => unrestricted],
      ['a role mapped to unrestricted', () => mappedUnrestricted],
    ])('%s: byte for byte the platform administrator’s', async (who, role) => {
      const admin = await reads(ADMIN);
      const own = await reads(role().cookies);
      expect(JSON.stringify(own), who).toBe(JSON.stringify(admin));
    });

    it.each(['deactivated', 'platform-unavailable'] as const)('%s: the restricted roles get every count, and no countsWithheld', async (axis) => {
      await withModuleOff(MODULE, axis, async () => {
        const admin = await reads(ADMIN);
        for (const [who, role] of restricted()) {
          const own = await reads(role.cookies);
          expect(JSON.stringify(own), `${axis} — ${who}`).toBe(JSON.stringify(admin));
          expect(JSON.stringify(own), `${axis} — ${who}`).not.toContain('countsWithheld');
        }
      });
    });
  });

  describe('US5-41 — a failure to read the visibility is not caught (TM-22)', () => {
    it('each read answers 5xx and carries no count', async () => {
      const port = scopePort(h);
      const spy = vi.spyOn(port, 'resolveScope').mockRejectedValue(new Error('scope read failed'));
      try {
        for (const url of [`${FEEDS}`, `${FEEDS}/${feedId}`, `${FEEDS}/${feedId}/runs`, `${FEEDS}/${feedId}/runs/${okRunId}`]) {
          const res = await send('GET', url, domestic.cookies);
          expect(res.status, `${url}: ${res.raw}`).toBeGreaterThanOrEqual(500);
          expect(res.raw, url).not.toContain('emittedCount');
        }
      } finally {
        spy.mockRestore();
      }
    });
  });
});
