import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminCreateQuoteRequest, AdminPatchQuoteRequest, QuoteRequestCommandPort } from '@endora-commerce/contracts';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { ADMIN } from '../product_visibility_rules/fixtures.js';

const QR = '/api/v1/admin/quote-requests';
const CODE = 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY';

interface Line {
  id: string;
  productId: string;
  variantId: string | null;
  quantity: number;
  agreedUnitPrice: number | null;
}
interface Quote {
  id: string;
  businessId: string | null;
  version: number;
  items: Line[];
}

/**
 * Spec 202 T083 (FR-041, FR-042, US3-1, US3-2, US3-5; owner answers 2026-12-02 Q1, Q2, Q4; FR-087;
 * research R-23 decision 2) — an operator restricted to a visibility category, through the admin
 * route and through `quoteRequestCommandPort`:
 *
 *  - **create** refuses a line outside the category with `items.<i>`, before anything is numbered;
 *  - **modify** checks only the lines that are new after pairing (Q2) — unpaired ones, a split-off
 *    line, a line whose product changed — and the paired lines whose variant changes (Q4), each on
 *    the variant it will be stored with. A paired out-of-category line keeps its quantity and price
 *    edits and can be removed (FR-042);
 *  - **share** re-checks nothing (Q1).
 *
 * The catalogue is `visibility-lines-fixture.ts`'s: `102` and the blue variant are outside "EUR > 0".
 */
describe('quote request lines — refused outside the operator’s visibility category (spec 202, T083)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  let port: QuoteRequestCommandPort;

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const quoteCount = async () =>
    (await sql<{ n: number }>(`select count(*)::int as n from "quote_requests" where "organization_id" = ?`, [TEST_ORGANIZATION_ID]))[0]!.n;

  const inject = async (method: 'GET' | 'POST' | 'PATCH', url: string, cookies: Record<string, string>, payload?: unknown, version?: number) => {
    const res = await h.app.inject({
      method,
      url,
      cookies,
      ...(payload !== undefined ? { payload: payload as never } : {}),
      ...(version !== undefined ? { headers: { 'if-match': `"${version}"` } } : {}),
    });
    return { status: res.statusCode, body: res.body ? res.json() : null, raw: res.body };
  };
  const createBody = (items: AdminCreateQuoteRequest['items'], extra: Partial<AdminCreateQuoteRequest> = {}): AdminCreateQuoteRequest => ({
    organizationId: TEST_ORGANIZATION_ID,
    customerAccountId: TEST_CUSTOMER_ID,
    items,
    ...extra,
  });
  const create = (cookies: Record<string, string>, items: AdminCreateQuoteRequest['items'], extra: Partial<AdminCreateQuoteRequest> = {}) =>
    inject('POST', QR, cookies, createBody(items, extra));
  const created = async (items: AdminCreateQuoteRequest['items']): Promise<Quote> => {
    const res = await create(ADMIN, items);
    expect(res.status, res.raw).toBe(201);
    return res.body.data as Quote;
  };
  /** A quote the platform administrator created and shared, as the restricted operator then finds it. */
  const sharedQuote = async (items: AdminCreateQuoteRequest['items']): Promise<Quote> => {
    const quote = await created(items);
    const shared = await inject('POST', `${QR}/${quote.id}/share`, ADMIN, undefined, quote.version);
    expect(shared.status, shared.raw).toBe(200);
    return shared.body.data as Quote;
  };
  const modify = (quote: Quote, items: AdminPatchQuoteRequest['items']) =>
    inject('PATCH', `${QR}/${quote.id}`, fx.restricted.cookies, { items }, quote.version);
  const lineOf = (quote: Quote, productId: string, variantId: string | null = null) => {
    const line = quote.items.find((l) => l.productId === productId && (l.variantId ?? null) === variantId);
    if (!line) throw new Error(`no line ${productId}/${variantId}`);
    return line;
  };

  const expectRefused = (res: { status: number; body: any; raw: string }, paths: string[]) => { // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it
    expect(res.status, res.raw).toBe(422);
    expect(res.body.error.code).toBe(CODE);
    expect(res.body.error.details).toEqual(paths.map((path) => ({ path })));
    expect(res.raw).not.toContain(fx.categoryName);
  };
  const asRestricted = <T>(work: () => Promise<T>) => withSystemScopeActingFor(fx.restricted.adminUserId, 'spec 202 T083: a restricted operator', work);
  const refusalOf = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      return error as { statusCode?: number; code?: string; details?: unknown };
    }
    throw new Error('expected a refusal');
  };
  const sequenceOf = (businessId: string | null) => Number(/(\d+)(?!.*\d)/.exec(businessId ?? '')?.[1] ?? NaN);

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    port = h.container.resolve<QuoteRequestCommandPort>('quoteRequestCommandPort');
  }, 5 * 60_000);

  afterAll(async () => {
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  describe('create (FR-041)', () => {
    it('refuses the hidden line, creates nothing and consumes no business id', async () => {
      const first = await create(fx.restricted.cookies, [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]);
      expect(first.status, first.raw).toBe(201);
      const before = await quoteCount();
      const refused = await create(fx.restricted.cookies, [
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: SEED_PRODUCT_102_ID, quantity: 1 },
      ]);
      expectRefused(refused, ['items.1']);
      expect(await quoteCount()).toBe(before);
      const next = await create(fx.restricted.cookies, [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]);
      expect(next.status, next.raw).toBe(201);
      expect(sequenceOf(next.body.data.businessId)).toBe(sequenceOf(first.body.data.businessId) + 1);
    });

    it('per variant: the qualifying variant is accepted, the other refused (US3-5)', async () => {
      const ok = await create(fx.restricted.cookies, [{ productId: fx.cfg.id, variantId: fx.cfg.red, quantity: 1 }]);
      expect(ok.status, ok.raw).toBe(201);
      expect(ok.raw).not.toContain(CODE);
      expectRefused(await create(fx.restricted.cookies, [{ productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1 }]), ['items.0']);
    });

    it('FR-087: a CRM opportunity hand-off is refused the same way', async () => {
      const before = await quoteCount();
      const res = await create(fx.restricted.cookies, [{ productId: SEED_PRODUCT_102_ID, quantity: 3 }], {
        origin: { type: 'crm_opportunity', id: randomUUID() },
      });
      expectRefused(res, ['items.0']);
      expect(await quoteCount()).toBe(before);
    });

    it('through quoteRequestCommandPort: refused for the restricted operator, accepted with no administrator (system)', async () => {
      const body = createBody([{ productId: SEED_PRODUCT_102_ID, quantity: 1 }], { salesChannelId: fx.channelId });
      const before = await quoteCount();
      const refusal = await refusalOf(asRestricted(() => port.create(body)));
      expect(refusal).toMatchObject({ statusCode: 422, code: CODE, details: [{ path: 'items.0' }] });
      expect(await quoteCount()).toBe(before);
      const system = await withSystemScope('spec 202 T083: a worker', () => port.create(body));
      expect(system.id).toBeTruthy();
    });

    it('an unrestricted administrator is unchanged', async () => {
      const res = await create(ADMIN, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]);
      expect(res.status, res.raw).toBe(201);
    });
  });

  describe('modify after a share, lines re-sent without ids (Q2, FR-042)', () => {
    it('(a) a paired out-of-category line keeps its quantity and price edits, and can be removed', async () => {
      let quote = await sharedQuote([
        { productId: SEED_PRODUCT_102_ID, quantity: 10, agreedUnitPrice: 9 },
        { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
      ]);
      const edited = await modify(quote, [
        { productId: SEED_PRODUCT_102_ID, quantity: 12, agreedUnitPrice: 8.5 },
        { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
      ]);
      expect(edited.status, edited.raw).toBe(200);
      quote = edited.body.data as Quote;
      expect(lineOf(quote, SEED_PRODUCT_102_ID)).toMatchObject({ quantity: 12, agreedUnitPrice: 8.5 });
      const removed = await modify(quote, [{ productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 }]);
      expect(removed.status, removed.raw).toBe(200);
      expect((removed.body.data as Quote).items.map((l) => l.productId)).toEqual([SEED_PRODUCT_101_ID]);
    });

    it('(b) the same product added in a new line is refused, and nothing changes', async () => {
      const quote = await sharedQuote([
        { productId: SEED_PRODUCT_102_ID, quantity: 10, agreedUnitPrice: 9 },
        { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
      ]);
      const res = await modify(quote, [
        { productId: SEED_PRODUCT_102_ID, quantity: 10, agreedUnitPrice: 9 },
        { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
        { productId: SEED_PRODUCT_102_ID, quantity: 99, agreedUnitPrice: 1 },
      ]);
      expectRefused(res, ['items.2']);
      const read = await inject('GET', `${QR}/${quote.id}`, ADMIN);
      expect(read.body.data.version).toBe(quote.version);
      expect((read.body.data as Quote).items.map((l) => l.id).sort()).toEqual(quote.items.map((l) => l.id).sort());
    });

    it('(c) a line split off an out-of-category line is refused — also when it inherits the stored variant', async () => {
      const quote = await sharedQuote([
        { productId: SEED_PRODUCT_102_ID, quantity: 10, agreedUnitPrice: 9 },
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 4, agreedUnitPrice: 2 },
      ]);
      const plain = lineOf(quote, SEED_PRODUCT_102_ID);
      const blue = lineOf(quote, fx.cfg.id, fx.cfg.blue);
      expectRefused(
        await modify(quote, [
          { id: plain.id, productId: SEED_PRODUCT_102_ID, quantity: 5, agreedUnitPrice: 9 },
          { splitFromId: plain.id, productId: SEED_PRODUCT_102_ID, quantity: 5, agreedUnitPrice: 9 },
          { id: blue.id, productId: fx.cfg.id, quantity: 4, agreedUnitPrice: 2 },
        ]),
        ['items.1'],
      );
      // No variant on the split line: it is stored with the blue variant it inherits, and judged on it
      // (the product alone is visible through its red variant).
      expectRefused(
        await modify(quote, [
          { id: plain.id, productId: SEED_PRODUCT_102_ID, quantity: 10, agreedUnitPrice: 9 },
          { id: blue.id, productId: fx.cfg.id, quantity: 2, agreedUnitPrice: 2 },
          { splitFromId: blue.id, productId: fx.cfg.id, quantity: 2, agreedUnitPrice: 2 },
        ]),
        ['items.2'],
      );
    });

    it('(d) a by-id line naming another variant: refused when it is out of category, accepted when it qualifies (Q4)', async () => {
      let quote = await sharedQuote([
        { productId: fx.cfg.id, variantId: fx.cfg.red, quantity: 3, agreedUnitPrice: 4 },
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 6, agreedUnitPrice: 5 },
      ]);
      let red = lineOf(quote, fx.cfg.id, fx.cfg.red);
      let blue = lineOf(quote, fx.cfg.id, fx.cfg.blue);
      // The stored variant re-sent, in another case, is not a change: the blue line is not checked.
      const unchanged = await modify(quote, [
        { id: red.id, productId: fx.cfg.id, variantId: fx.cfg.red.toUpperCase(), quantity: 3, agreedUnitPrice: 4 },
        { id: blue.id, productId: fx.cfg.id, variantId: fx.cfg.blue.toUpperCase(), quantity: 6, agreedUnitPrice: 5 },
      ]);
      expect(unchanged.status, unchanged.raw).toBe(200);
      quote = unchanged.body.data as Quote;
      red = lineOf(quote, fx.cfg.id, fx.cfg.red);
      blue = lineOf(quote, fx.cfg.id, fx.cfg.blue);

      expectRefused(
        await modify(quote, [
          { id: red.id, productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 3, agreedUnitPrice: 4 },
          { id: blue.id, productId: fx.cfg.id, quantity: 6, agreedUnitPrice: 5 },
        ]),
        ['items.0'],
      );
      const accepted = await modify(quote, [
        { id: red.id, productId: fx.cfg.id, quantity: 3, agreedUnitPrice: 4 },
        { id: blue.id, productId: fx.cfg.id, variantId: fx.cfg.red, quantity: 7, agreedUnitPrice: 4.5 },
      ]);
      expect(accepted.status, accepted.raw).toBe(200);
      expect((accepted.body.data as Quote).items.find((l) => l.quantity === 7)).toMatchObject({ variantId: fx.cfg.red, quantity: 7, agreedUnitPrice: 4.5 });
    });

    it('(e) a line whose product changes is refused (US3-1)', async () => {
      const quote = await sharedQuote([{ productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 }]);
      const line = lineOf(quote, SEED_PRODUCT_101_ID);
      expectRefused(await modify(quote, [{ id: line.id, productId: SEED_PRODUCT_102_ID, quantity: 5, agreedUnitPrice: 3 }]), ['items.0']);
    });

    it('through quoteRequestCommandPort: the same refusal for the restricted operator; none with no administrator', async () => {
      const quote = await sharedQuote([{ productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 }]);
      const patch: AdminPatchQuoteRequest = {
        items: [
          { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
          { productId: SEED_PRODUCT_102_ID, quantity: 1, agreedUnitPrice: 1 },
        ],
      };
      const refusal = await refusalOf(asRestricted(() => port.update(quote.id, patch)));
      expect(refusal).toMatchObject({ statusCode: 422, code: CODE, details: [{ path: 'items.1' }] });
      const system = await withSystemScope('spec 202 T083: a worker', () => port.update(quote.id, patch));
      expect(system.id).toBe(quote.id);
    });

    it('FR-087: a quote from a CRM opportunity hand-off is modified under the same rule', async () => {
      const handedOff = await create(ADMIN, [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 2 }], {
        origin: { type: 'crm_opportunity', id: randomUUID() },
      });
      expect(handedOff.status, handedOff.raw).toBe(201);
      const quote = handedOff.body.data as Quote;
      expectRefused(
        await modify(quote, [
          { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 2 },
          { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1, agreedUnitPrice: 2 },
        ]),
        ['items.1'],
      );
    });
  });

  describe('share (Q1)', () => {
    it('a quote holding an out-of-category line is shared by the restricted operator: nothing is re-checked', async () => {
      const quote = await created([
        { productId: SEED_PRODUCT_102_ID, quantity: 2, agreedUnitPrice: 9 },
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1, agreedUnitPrice: 2 },
      ]);
      const shared = await inject('POST', `${QR}/${quote.id}/share`, fx.restricted.cookies, undefined, quote.version);
      expect(shared.status, shared.raw).toBe(200);
    });
  });
});
