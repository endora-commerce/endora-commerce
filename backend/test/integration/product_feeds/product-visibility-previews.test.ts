import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FeedTemplate } from '../../helpers/package-entities.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { setChannelStorefrontUrl } from '../../helpers/seed-product-feeds.js';
import {
  setupCatalogVisibilityFixture,
  type CatalogVisibilityFixture,
} from '../../helpers/catalog-visibility-fixture.js';
import { ADMIN, call, roleWith, settleFlags, type TestRole } from '../product_visibility_rules/fixtures.js';

/**
 * `specs/202-product-visibility-rules/` T151 (FR-106, D29, FR-005, TM-22; US5-33 – US5-35) — the two
 * draft previews, narrowed by the acting administrator's product visibility.
 *
 * The catalogue is `setupCatalogVisibilityFixture`'s: the category is "PLN > 0"; P1 is priced and
 * visible; P5 is visible through its red variant while its blue variant (which sorts first by SKU)
 * is hidden; `hidden` has no price at all. The channel `CH2` (PLN and EUR) carries all three; `CH3`
 * (EUR) carries only `hidden`. `hidden` gets an EUR base price so a EUR feed still publishes it while
 * the PLN category keeps it hidden — the run pin needs a product the feed emits and the user cannot
 * see. P1 and P5 get EUR product prices too, so the EUR run prices every line and is not failed by
 * the skip-share threshold.
 *
 * - US5-33: the template preview of a hidden product answers byte for byte as an unknown product
 *   (without the `requestId`); a hidden variant as an unknown variant; with no variant named, the
 *   visible variant is rendered.
 * - US5-34: the selection preview's `matchedCount` and sample hold only visible products.
 * - US5-35: unrestricted administrators and the module off get today's answers; a feed run still
 *   emits the hidden product (runs are not narrowed, FR-087).
 */

const MODULE = 'product_visibility_rules';
const SELECTION = '/api/v1/admin/feed-previews/selection';
const TEMPLATE = '/api/v1/admin/feed-previews/template';
const PREVIEW_PERMISSIONS = ['product_feeds:read', 'product_feeds:write', 'catalog:read'] as const;

interface Answer {
  status: number;
  raw: string;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it
}

describe('product feed previews — narrowed for a restricted administrator (spec 202 T151)', () => {
  let h: BackendServerHandle;
  let fx: CatalogVisibilityFixture;
  let domestic: TestRole;
  let failClosed: TestRole;
  let unrestricted: TestRole;
  let selfLifting: TestRole;
  let mappedUnrestricted: TestRole;
  let ch2: string;
  let ch3: string;
  let googleTemplateId: string;
  /** SKUs as a draft's `sku` field renders them. */
  const skus: Record<'p1' | 'p5r' | 'p5b' | 'hidden' | 'hiddenVariant', string> = {} as never;

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);

  const post = async (url: string, cookies: Record<string, string>, payload: unknown): Promise<Answer> => {
    const res = await h.app.inject({ method: 'POST', url, cookies, payload: payload as never });
    return { status: res.statusCode, raw: res.body, body: res.body ? JSON.parse(res.body) : null };
  };

  /** The envelope without the one field that differs per request. */
  const withoutRequestId = (answer: Answer) => {
    const body = structuredClone(answer.body) as { error?: Record<string, unknown> };
    if (body.error) delete body.error['requestId'];
    return { status: answer.status, body };
  };

  const selection = (cookies: Record<string, string>, salesChannelId: string) =>
    post(SELECTION, cookies, { salesChannelId, selectionRule: { kind: 'all' } });

  const template = (cookies: Record<string, string>, productId: string, variantId?: string) =>
    post(TEMPLATE, cookies, {
      draft: {
        providerCode: 'custom',
        outputFormat: 'csv',
        itemGranularity: 'variant',
        taxonomyProviderCode: null,
        fields: [{ outputName: 'sku', sourceKind: 'sku', sortOrder: 0 }],
      },
      context: { salesChannelId: ch2, languageCode: 'pl-PL', currencyCode: 'PLN' },
      productId,
      ...(variantId !== undefined ? { variantId } : {}),
    });

  const renderedSku = (answer: Answer) => {
    expect(answer.status, answer.raw).toBe(200);
    return answer.body.data.fields[0].value as string | null;
  };

  const sampleIds = (answer: Answer) => {
    expect(answer.status, answer.raw).toBe(200);
    return (answer.body.data.sample as Array<{ id: string }>).map((s) => s.id).sort();
  };

  const restricted = () =>
    [
      ['a role mapped to a category', domestic],
      ['a fail-closed role', failClosed],
    ] as const;

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupCatalogVisibilityFixture(h);
    ch2 = fx.f.channels.CH2.id;
    ch3 = fx.f.channels.CH3.id;
    await setChannelStorefrontUrl(h, fx.f.channels.CH2.code);

    for (const id of [fx.visible.id, fx.configurable.id, fx.hidden.id]) {
      await sql(`insert into "sales_channel_products" ("sales_channel_id", "product_id") values (?, ?) on conflict do nothing`, [ch2, id]);
    }
    await sql(`insert into "sales_channel_products" ("sales_channel_id", "product_id") values (?, ?) on conflict do nothing`, [ch3, fx.hidden.id]);
    // EUR only: the PLN category keeps it hidden, a EUR feed can still price it.
    await fx.f.setBase({ id: fx.hidden.id }, { product: [{ minQuantity: 1, maxQuantity: null, amount: '20' }], variants: {} }, 'EUR');
    // P1 and P5 in EUR too, so the EUR feed run is not failed by the skip-share threshold: a
    // variant with no price of its own takes its product's, so an unpriced product's lines are all skipped, and
    // without these three of the four would be. EUR leaves the PLN category's visibility alone.
    for (const product of [fx.f.products.P1, fx.f.products.P5]) {
      await fx.f.setBase(product, { product: [{ minQuantity: 1, maxQuantity: null, amount: '25' }], variants: {} }, 'EUR');
    }
    await settleFlags(h);

    const variantSkus = await sql<{ id: string; sku: string }>(
      `select "id", "sku" from "product_variants" where "id" = any(?::uuid[])`,
      [`{${[fx.configurable.visibleVariant, fx.configurable.hiddenVariant, fx.hidden.variantId].join(',')}}`],
    );
    const skuOf = (id: string) => variantSkus.find((v) => v.id === id)!.sku;
    skus.p5r = skuOf(fx.configurable.visibleVariant);
    skus.p5b = skuOf(fx.configurable.hiddenVariant);
    skus.hiddenVariant = skuOf(fx.hidden.variantId);
    skus.hidden = fx.hidden.sku;
    googleTemplateId = (await h.em().findOneOrFail(FeedTemplate, { systemCode: 'google_merchant_v1' })).id;

    domestic = await roleWith(h, PREVIEW_PERMISSIONS, 'pvr_prev_dom');
    const mapped = await call(h, 'PUT', `/role-mappings/${domestic.roleId}`, { payload: { target: { kind: 'category', categoryId: fx.categoryId } } });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    // Unmapped and holding `rfqs:handle`: fail-closed (FR-023).
    failClosed = await roleWith(h, [...PREVIEW_PERMISSIONS, 'rfqs:handle'], 'pvr_prev_fc');
    // Unmapped and without `rfqs:handle`: unrestricted.
    unrestricted = await roleWith(h, PREVIEW_PERMISSIONS, 'pvr_prev_plain');
    selfLifting = await roleWith(h, [...PREVIEW_PERMISSIONS, 'rfqs:handle', 'admin_users:manage'], 'pvr_prev_lift');
    mappedUnrestricted = await roleWith(h, [...PREVIEW_PERMISSIONS, 'rfqs:handle'], 'pvr_prev_unr');
    const unrestrictedMapping = await call(h, 'PUT', `/role-mappings/${mappedUnrestricted.roleId}`, { payload: { target: { kind: 'unrestricted' } } });
    expect(unrestrictedMapping.status, JSON.stringify(unrestrictedMapping.body)).toBe(200);
  }, 5 * 60_000);

  afterAll(async () => {
    if (h) {
      await fx?.teardown();
      await teardownBackendServer(h);
    }
  });

  it('fixture: the platform administrator previews all three products, and P5 renders its blue variant first', async () => {
    expect(sampleIds(await selection(ADMIN, ch2))).toEqual([fx.visible.id, fx.configurable.id, fx.hidden.id].sort());
    expect(renderedSku(await template(ADMIN, fx.configurable.id))).toBe(skus.p5b);
    expect(renderedSku(await template(ADMIN, fx.hidden.id))).toBe(skus.hiddenVariant);
  });

  describe('US5-33 — the template preview', () => {
    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: a hidden product answers byte for byte as an unknown product', async (who, role) => {
      const unknown = await template(role().cookies, randomUUID());
      expect(unknown.status, unknown.raw).toBe(404);
      const hidden = await template(role().cookies, fx.hidden.id);
      expect(withoutRequestId(hidden), who).toEqual(withoutRequestId(unknown));
      expect(hidden.raw, who).not.toContain(skus.hidden);
      expect(hidden.raw, who).not.toContain(skus.hiddenVariant);
      // The same in upper case: the spelling of the request tells nothing apart.
      expect(withoutRequestId(await template(role().cookies, fx.hidden.id.toUpperCase())), who).toEqual(withoutRequestId(unknown));
    });

    it('a mapped role: a hidden variant of a visible product answers as an unknown variant on it', async () => {
      const unknownVariant = await template(domestic.cookies, fx.configurable.id, randomUUID());
      expect(unknownVariant.status, unknownVariant.raw).toBe(404);
      const hiddenVariant = await template(domestic.cookies, fx.configurable.id, fx.configurable.hiddenVariant);
      expect(withoutRequestId(hiddenVariant)).toEqual(withoutRequestId(unknownVariant));
      expect(hiddenVariant.raw).not.toContain(skus.p5b);
    });

    it('a mapped role: with no variant named, the visible variant renders, never the hidden first one', async () => {
      expect(renderedSku(await template(domestic.cookies, fx.configurable.id))).toBe(skus.p5r);
    });

    it('a mapped role: a visible product and variant named in upper case render', async () => {
      expect(renderedSku(await template(domestic.cookies, fx.configurable.id.toUpperCase(), fx.configurable.visibleVariant.toUpperCase()))).toBe(
        skus.p5r,
      );
      expect(renderedSku(await template(domestic.cookies, fx.visible.id.toUpperCase()))).toEqual(expect.any(String));
    });

    it('a fail-closed role: every product answers as unknown', async () => {
      const unknown = withoutRequestId(await template(failClosed.cookies, randomUUID()));
      for (const id of [fx.visible.id, fx.configurable.id, fx.hidden.id]) {
        expect(withoutRequestId(await template(failClosed.cookies, id)), id).toEqual(unknown);
      }
    });
  });

  describe('US5-34 — the selection preview', () => {
    it('a mapped role: matchedCount and the sample hold only the visible products', async () => {
      const answer = await selection(domestic.cookies, ch2);
      expect(answer.body.data.matchedCount).toBe(2);
      expect(sampleIds(answer)).toEqual([fx.visible.id, fx.configurable.id].sort());
      expect(answer.raw).not.toContain(fx.hidden.id);
      expect(answer.raw).not.toContain(skus.hidden);
    });

    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: a channel of hidden products only ⇒ matchedCount 0 and an empty sample', async (_who, role) => {
      const answer = await selection(role().cookies, ch3);
      expect(answer.status, answer.raw).toBe(200);
      expect(answer.body.data).toEqual({ matchedCount: 0, sample: [] });
    });

    it('a fail-closed role: nothing on the channel either', async () => {
      const answer = await selection(failClosed.cookies, ch2);
      expect(answer.status, answer.raw).toBe(200);
      expect(answer.body.data).toEqual({ matchedCount: 0, sample: [] });
    });
  });

  describe('US5-35 — today’s answers (pins)', () => {
    const todayFor = async (cookies: Record<string, string>, who: string) => {
      const ch2Answer = await selection(cookies, ch2);
      expect(ch2Answer.body.data.matchedCount, who).toBe(3);
      expect(sampleIds(ch2Answer), who).toEqual([fx.visible.id, fx.configurable.id, fx.hidden.id].sort());
      expect((await selection(cookies, ch3)).body.data.matchedCount, who).toBe(1);
      expect(renderedSku(await template(cookies, fx.hidden.id)), who).toBe(skus.hiddenVariant);
      expect(renderedSku(await template(cookies, fx.configurable.id)), who).toBe(skus.p5b);
      expect(renderedSku(await template(cookies, fx.configurable.id, fx.configurable.hiddenVariant)), who).toBe(skus.p5b);
    };

    it('the platform administrator and the unrestricted kinds of role', async () => {
      await todayFor(ADMIN, 'the platform administrator');
      await todayFor(unrestricted.cookies, 'an unmapped role that is not fail-closed');
      await todayFor(selfLifting.cookies, 'a role holding a self-lifting permission');
      await todayFor(mappedUnrestricted.cookies, 'a role mapped to unrestricted');
    });

    it.each(['deactivated', 'platform-unavailable'] as const)('%s: the restricted roles get today’s answers', async (axis) => {
      await withModuleOff(MODULE, axis, async () => {
        for (const [who, role] of restricted()) await todayFor(role.cookies, `${axis} — ${who}`);
      });
    });

    it('a feed run on the channel still emits the hidden product (runs are not narrowed, FR-087)', async () => {
      const created = await post('/api/v1/admin/product-feeds', ADMIN, {
        name: 'PVR preview pin',
        slug: `pvr-prev-${randomUUID().slice(0, 8)}`,
        feedTemplateId: googleTemplateId,
        salesChannelId: ch2,
        languageCode: 'pl-PL',
        currencyCode: 'EUR',
        pricePresentation: 'net',
      });
      expect(created.status, created.raw).toBe(201);
      const run = await h.productFeeds.generation.generateNow(created.body.data.feed.id as string, { trigger: 'manual' });
      // On failure, say why: the run's failure code and counters, and which lines it skipped.
      const { status, failureCode, failureDetail, consideredCount, emittedCount, skippedCount } = run;
      const skips = await sql(`select "reason", "sku", "output_name" from "product_feed_run_issues" where "feed_run_id" = ? and "severity" = 'skip'`, [run.id]);
      const why = JSON.stringify({ status, failureCode, failureDetail, consideredCount, emittedCount, skippedCount, skips });
      expect(['completed', 'completed_with_warnings'], why).toContain(run.status);
      const file = await h.app.inject({ method: 'GET', url: `/api/v1/public/product-feeds/${created.body.data.issuedToken.token as string}` });
      expect(file.statusCode, file.body.slice(0, 300)).toBe(200);
      // A variant feed: the hidden product's line carries its variant's SKU or its own.
      expect(file.body.includes(skus.hiddenVariant) || file.body.includes(skus.hidden), file.body.slice(0, 2_000)).toBe(true);
    });
  });
});
