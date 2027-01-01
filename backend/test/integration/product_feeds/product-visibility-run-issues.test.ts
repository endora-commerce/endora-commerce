import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FeedRun, FeedRunIssue, FeedTemplate, Product } from '../../helpers/package-entities.js';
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
import { ADMIN, call, flagsOf, roleWith, scopePort, settleFlags, type TestRole } from '../product_visibility_rules/fixtures.js';

/**
 * `specs/202-product-visibility-rules/` T152 (FR-107, D30, FR-023, TM-22, R9-W2; US5-36 – US5-38) — a
 * run's issue list and its CSV export, narrowed by the acting administrator's product visibility.
 *
 * The run and its `product_feed_run_issues` rows are written directly, over
 * `setupCatalogVisibilityFixture`'s catalogue (category "PLN > 0"): a visible product (P1), a hidden
 * product, a hidden variant of a visible product (P5's blue), a visible variant (P5's red), a
 * soft-deleted product that was priced (and so may still carry a visible flag), and a feed-level row.
 * A restricted administrator gets the visible and feed-level rows only; a fail-closed one the
 * feed-level rows only. Filters and the limit apply after narrowing. The run's recorded counts are
 * withheld from the restricted roles (D31, FR-109; amended 2026-12-14, before: an accepted oracle). Unrestricted administrators and the module off get every
 * row.
 */

const FEEDS = '/api/v1/admin/product-feeds';
const MODULE = 'product_visibility_rules';
const FEED_PERMISSIONS = ['product_feeds:read', 'product_feeds:write'] as const;

interface Answer {
  status: number;
  raw: string;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it
  headers: Record<string, unknown>;
}

interface IssueRow {
  id: string;
  severity: string;
  reason: string;
  productId: string | null;
  variantId: string | null;
  sku: string | null;
  outputName: string | null;
  detail: string | null;
}

describe('run issues — narrowed for a restricted administrator (spec 202 T152)', () => {
  let h: BackendServerHandle;
  let fx: CatalogVisibilityFixture;
  let domestic: TestRole;
  let failClosed: TestRole;
  let unrestricted: TestRole;
  let selfLifting: TestRole;
  let mappedUnrestricted: TestRole;
  let feedId: string;
  let feedSlug: string;
  let runId: string;
  let deletedProductId: string;
  /** Issue ids by what they name. */
  const issue: Record<'visibleProduct' | 'hiddenProduct' | 'hiddenVariant' | 'visibleVariant' | 'deletedProduct' | 'feedLevel', string> =
    {} as never;

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);

  const get = async (url: string, cookies: Record<string, string>): Promise<Answer> => {
    const res = await h.app.inject({ method: 'GET', url, cookies });
    const json = String(res.headers['content-type'] ?? '').includes('application/json');
    return { status: res.statusCode, raw: res.body, body: json && res.body ? JSON.parse(res.body) : null, headers: res.headers };
  };

  const issues = async (cookies: Record<string, string>, query = '', run = runId): Promise<IssueRow[]> => {
    const res = await get(`${FEEDS}/${feedId}/runs/${run}/issues${query ? `?${query}` : ''}`, cookies);
    expect(res.status, res.raw).toBe(200);
    expect(res.body.pagination).toEqual({ cursor: null, hasMore: false, limit: Number(new URLSearchParams(query).get('limit') ?? 50) });
    return res.body.data as IssueRow[];
  };

  const ids = (rows: IssueRow[]) => rows.map((r) => r.id);

  /** The export's data rows, as `productId` cells, in file order. */
  const exportOf = async (cookies: Record<string, string>) => {
    const res = await get(`${FEEDS}/${feedId}/runs/${runId}/issues/export`, cookies);
    expect(res.status, res.raw.slice(0, 300)).toBe(200);
    const lines = res.raw.split('\n').filter((line) => line.length > 0);
    return { res, header: lines[0], rows: lines.slice(1) };
  };

  const restricted = () =>
    [
      ['a role mapped to a category', domestic, 'mapped'],
      ['a fail-closed role', failClosed, 'failClosed'],
    ] as const;

  /** What each kind of caller may see of the main run, in the list's order. */
  const expected = (kind: 'mapped' | 'failClosed' | 'all') => {
    // Ordered as the list orders: reason, then createdAt, then id.
    const all = [issue.hiddenVariant, issue.visibleVariant, issue.visibleProduct, issue.hiddenProduct, issue.deletedProduct, issue.feedLevel];
    if (kind === 'all') return all;
    if (kind === 'failClosed') return [issue.feedLevel];
    return [issue.visibleVariant, issue.visibleProduct, issue.feedLevel];
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupCatalogVisibilityFixture(h);
    const em = h.em();

    domestic = await roleWith(h, FEED_PERMISSIONS, 'pvr_iss_dom');
    const mapped = await call(h, 'PUT', `/role-mappings/${domestic.roleId}`, { payload: { target: { kind: 'category', categoryId: fx.categoryId } } });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    // Unmapped and holding `rfqs:handle`: fail-closed (FR-023).
    failClosed = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle'], 'pvr_iss_fc');
    unrestricted = await roleWith(h, FEED_PERMISSIONS, 'pvr_iss_plain');
    selfLifting = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle', 'admin_users:manage'], 'pvr_iss_lift');
    mappedUnrestricted = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle'], 'pvr_iss_unr');
    const unrestrictedMapping = await call(h, 'PUT', `/role-mappings/${mappedUnrestricted.roleId}`, { payload: { target: { kind: 'unrestricted' } } });
    expect(unrestrictedMapping.status, JSON.stringify(unrestrictedMapping.body)).toBe(200);

    // A priced product, soft-deleted after its flag was built: existence is read from `catalog`,
    // never inferred from a flag that may outlive the product.
    const stamp = randomUUID().slice(0, 8);
    const gone = em.create(Product, {
      sku: `GONE-${stamp}`,
      slug: `gone-${stamp}`,
      type: 'simple',
      status: 'active',
      name: `Gone ${stamp}`,
      description: 'Gone',
      visibility: 'public',
      attributeValues: {},
    });
    await em.persist(gone).flush();
    deletedProductId = gone.id;
    await fx.f.setBase({ id: gone.id }, { product: [{ minQuantity: 1, maxQuantity: null, amount: '10' }], variants: {} });
    await flagsOf(h).requestRebuild(['PLN']);
    await settleFlags(h);
    // Visible to the mapped role while it is live: the row below is left out for being gone, not hidden.
    const domesticScope = await scopePort(h).resolveScope(domestic.adminUserId);
    expect((await scopePort(h).filterVisible(domesticScope, { productIds: [gone.id] })).productIds.has(gone.id)).toBe(true);
    await sql(`update "products" set "deleted_at" = now() where "id" = ?`, [gone.id]);

    const templateId = (await em.findOneOrFail(FeedTemplate, { systemCode: 'google_merchant_v1' })).id;
    feedSlug = `pvr-issues-${stamp}`;
    const created = await h.app.inject({
      method: 'POST',
      url: FEEDS,
      cookies: ADMIN,
      payload: {
        name: 'PVR issues feed',
        slug: feedSlug,
        feedTemplateId: templateId,
        salesChannelId: fx.f.channels.CH1.id,
        languageCode: 'pl-PL',
        currencyCode: 'PLN',
        pricePresentation: 'net',
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    feedId = (created.json() as { data: { feed: { id: string } } }).data.feed.id;

    const run = em.create(FeedRun, {
      productFeedId: feedId,
      trigger: 'manual',
      status: 'completed_with_warnings',
      consideredCount: 7,
      emittedCount: 3,
      skippedCount: 4,
      warningCount: 2,
      issueOverflow: true,
      startedAt: new Date('2026-12-11T08:00:00.000Z'),
      finishedAt: new Date('2026-12-11T08:01:00.000Z'),
    });
    await em.persist(run).flush();
    runId = run.id;

    const at = (seconds: number) => new Date(Date.parse('2026-12-11T08:00:00.000Z') + seconds * 1_000);
    const write = (data: Partial<IssueRow> & { severity: 'skip' | 'warning'; reason: string; createdAt: Date }) =>
      em.create(FeedRunIssue, { feedRunId: runId, ...data } as never) as unknown as { id: string };
    // `missing_image` sorts first; inside it the hidden variant is older, so it is the first row.
    const rows = {
      hiddenVariant: write({ severity: 'warning', reason: 'missing_image', productId: fx.configurable.id, variantId: fx.configurable.hiddenVariant, sku: 'P5B', createdAt: at(1) }),
      visibleVariant: write({ severity: 'warning', reason: 'missing_image', productId: fx.configurable.id, variantId: fx.configurable.visibleVariant, sku: 'P5R', createdAt: at(2) }),
      visibleProduct: write({ severity: 'skip', reason: 'missing_price', productId: fx.visible.id, sku: 'P1', detail: 'no price', createdAt: at(3) }),
      hiddenProduct: write({ severity: 'skip', reason: 'missing_price', productId: fx.hidden.id, sku: fx.hidden.sku, detail: 'no price', createdAt: at(4) }),
      deletedProduct: write({ severity: 'skip', reason: 'missing_price', productId: deletedProductId, sku: 'GONE', createdAt: at(5) }),
      feedLevel: write({ severity: 'warning', reason: 'unmapped_provider_category', outputName: 'google_product_category', createdAt: at(6) }),
    };
    await em.flush();
    for (const [key, row] of Object.entries(rows)) issue[key as keyof typeof issue] = row.id;
  }, 5 * 60_000);

  afterAll(async () => {
    if (h) {
      await fx?.teardown();
      await teardownBackendServer(h);
    }
  });

  it('fixture: the platform administrator gets every row, in the list’s order', async () => {
    expect(ids(await issues(ADMIN))).toEqual(expected('all'));
  });

  describe('US5-36 — the list', () => {
    it.each([
      ['a role mapped to a category', () => domestic, 'mapped' as const],
      ['a fail-closed role', () => failClosed, 'failClosed' as const],
    ])('%s: exactly the visible and feed-level rows, each as the platform administrator’s', async (_who, role, kind) => {
      const admin = new Map((await issues(ADMIN)).map((r) => [r.id, r]));
      const rows = await issues(role().cookies);
      expect(ids(rows)).toEqual(expected(kind));
      for (const row of rows) expect(JSON.stringify(row)).toBe(JSON.stringify(admin.get(row.id)));
    });

    it('a mapped role: the filters apply to the rows it may see', async () => {
      expect(ids(await issues(domestic.cookies, 'severity=skip'))).toEqual([issue.visibleProduct]);
      expect(ids(await issues(domestic.cookies, 'severity=warning'))).toEqual([issue.visibleVariant, issue.feedLevel]);
      expect(ids(await issues(domestic.cookies, 'reason=missing_price'))).toEqual([issue.visibleProduct]);
      expect(ids(await issues(domestic.cookies, 'reason=missing_image'))).toEqual([issue.visibleVariant]);
      expect(ids(await issues(domestic.cookies, 'severity=warning&reason=unmapped_provider_category'))).toEqual([issue.feedLevel]);
      expect(ids(await issues(failClosed.cookies, 'severity=skip'))).toEqual([]);
    });

    it('a mapped role: with limit=1 and the first-ordered row hidden, the answer is the first visible row', async () => {
      expect(ids(await issues(ADMIN, 'limit=1'))).toEqual([issue.hiddenVariant]);
      expect(ids(await issues(domestic.cookies, 'limit=1'))).toEqual([issue.visibleVariant]);
      expect(ids(await issues(domestic.cookies, 'limit=2'))).toEqual([issue.visibleVariant, issue.visibleProduct]);
      expect(ids(await issues(failClosed.cookies, 'limit=1'))).toEqual([issue.feedLevel]);
    });
  });

  describe('R9-W2 — the walk past one page', () => {
    let longRun: string;
    let firstVisible: string;
    let secondVisible: string;

    beforeAll(async () => {
      const em = h.em();
      const run = em.create(FeedRun, { productFeedId: feedId, trigger: 'manual', status: 'completed_with_warnings' });
      await em.persist(run).flush();
      longRun = run.id;
      // 1 100 rows of the hidden product, older than the visible ones and of the same reason, so more
      // than two pages of 500 precede the first visible row whatever the order of reasons.
      await sql(
        `insert into "product_feed_run_issues" ("id", "feed_run_id", "severity", "reason", "product_id", "sku", "created_at")
         select gen_random_uuid(), ?, 'skip', 'missing_price', ?, 'HIDDEN', ?::timestamptz + (g || ' milliseconds')::interval
           from generate_series(1, 1100) g`,
        [longRun, fx.hidden.id, '2026-12-11T07:00:00.000Z'],
      );
      const write = (productId: string, createdAt: string) =>
        em.create(FeedRunIssue, { feedRunId: longRun, severity: 'skip', reason: 'missing_price', productId, sku: 'VISIBLE', createdAt: new Date(createdAt) } as never) as unknown as {
          id: string;
        };
      firstVisible = write(fx.visible.id, '2026-12-11T09:00:00.000Z').id;
      secondVisible = write(fx.configurable.id, '2026-12-11T09:00:01.000Z').id;
      await em.flush();
    });

    it('more than one page of hidden rows before the first visible one: limit=1 answers it', async () => {
      expect(ids(await issues(domestic.cookies, 'limit=1', longRun))).toEqual([firstVisible]);
    });

    it('the rows run out before the limit: every visible row, and no more', async () => {
      expect(ids(await issues(domestic.cookies, 'limit=50', longRun))).toEqual([firstVisible, secondVisible]);
      expect(ids(await issues(failClosed.cookies, 'limit=50', longRun))).toEqual([]);
    });

    it('the platform administrator still reads the first page as recorded (pin)', async () => {
      const rows = await issues(ADMIN, 'limit=50', longRun);
      expect(rows).toHaveLength(50);
      expect(rows.every((r) => r.productId === fx.hidden.id)).toBe(true);
    });
  });

  describe('US5-37 — the CSV export', () => {
    it.each([
      ['a role mapped to a category', () => domestic, 'mapped' as const],
      ['a fail-closed role', () => failClosed, 'failClosed' as const],
    ])('%s: holds exactly the list’s rows, header and Content-Disposition as today', async (who, role, kind) => {
      const admin = await exportOf(ADMIN);
      const own = await exportOf(role().cookies);
      expect(own.header, who).toBe(admin.header);
      expect(own.header, who).toBe('\uFEFFseverity,reason,sku,productId,variantId,outputName,detail');
      expect(own.res.headers['content-disposition'], who).toBe(`attachment; filename="${feedSlug}-run-issues.csv"`);
      expect(String(own.res.headers['content-type']), who).toContain('text/csv');

      const listed = await issues(role().cookies, 'limit=200');
      expect(ids(listed).sort(), who).toEqual(expected(kind).sort());
      // Each kept CSV line is the platform administrator's line for the same row.
      expect(own.rows.length, who).toBe(listed.length);
      for (const line of own.rows) expect(admin.rows, who).toContain(line);
      const lineOf = (row: IssueRow) => admin.rows.find((line) => line.startsWith(`${row.severity},${row.reason},${row.sku ?? ''},${row.productId ?? ''},${row.variantId ?? ''},`));
      expect(own.rows.sort(), who).toEqual(listed.map((row) => lineOf(row)!).sort());
      expect(own.res.raw, who).not.toContain(fx.hidden.id);
      expect(own.res.raw, who).not.toContain(deletedProductId);
      expect(own.res.raw, who).not.toContain(fx.configurable.hiddenVariant);
    });
  });

  describe('US5-38 — counts as recorded for unrestricted callers, withheld from restricted ones (D31), and today’s rows (pins)', () => {
    it('run detail, runs list and feed detail answer the recorded counts to the platform administrator and null to the restricted roles', async () => {
      const read = async (cookies: Record<string, string>) => {
        const detail = await get(`${FEEDS}/${feedId}/runs/${runId}`, cookies);
        const list = await get(`${FEEDS}/${feedId}/runs`, cookies);
        const feed = await get(`${FEEDS}/${feedId}`, cookies);
        for (const res of [detail, list, feed]) expect(res.status, res.raw).toBe(200);
        const pick = (run: Record<string, unknown>) => ({
          consideredCount: run['consideredCount'],
          emittedCount: run['emittedCount'],
          skippedCount: run['skippedCount'],
          warningCount: run['warningCount'],
          issueOverflow: run['issueOverflow'],
        });
        return {
          detail: pick(detail.body.data),
          listed: pick((list.body.data as Array<Record<string, unknown>>).find((r) => r['id'] === runId)!),
          publishedItemCount: feed.body.data.publishedItemCount,
        };
      };
      const admin = await read(ADMIN);
      expect(admin.detail).toEqual({ consideredCount: 7, emittedCount: 3, skippedCount: 4, warningCount: 2, issueOverflow: true });
      expect(admin.listed).toEqual(admin.detail);
      const withheld = { consideredCount: null, emittedCount: null, skippedCount: null, warningCount: null, issueOverflow: null };
      for (const [who, role] of restricted()) {
        expect(await read(role.cookies), who).toEqual({ detail: withheld, listed: withheld, publishedItemCount: null });
      }
      expect(await read(unrestricted.cookies)).toEqual(admin);
    });

    it.each([
      ['an unmapped role that is not fail-closed', () => unrestricted],
      ['a role holding a self-lifting permission', () => selfLifting],
      ['a role mapped to unrestricted', () => mappedUnrestricted],
    ])('%s gets every row', async (who, role) => {
      expect(ids(await issues(role().cookies)), who).toEqual(expected('all'));
      expect((await exportOf(role().cookies)).rows, who).toHaveLength(expected('all').length);
      expect(ids(await issues(role().cookies, 'limit=1')), who).toEqual([issue.hiddenVariant]);
    });

    it.each(['deactivated', 'platform-unavailable'] as const)('%s: the restricted roles get every row', async (axis) => {
      await withModuleOff(MODULE, axis, async () => {
        for (const [who, role] of restricted()) {
          expect(ids(await issues(role.cookies)), `${axis} — ${who}`).toEqual(expected('all'));
          expect((await exportOf(role.cookies)).rows, `${axis} — ${who}`).toHaveLength(expected('all').length);
        }
      });
    });
  });
});
