import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminCreateQuoteRequest, AdminPatchQuoteRequest, QuoteRequestCommandPort } from '@endora-commerce/contracts';
import { resolveTenantContext } from '@endora-commerce/platform/composition';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { ADMIN } from '../product_visibility_rules/fixtures.js';

const QR = '/api/v1/admin/quote-requests';
const MODULE = 'product_visibility_rules';

interface Quote {
  id: string;
  businessId: string | null;
  version: number;
}

/**
 * Spec 202 T119 (FR-095, FR-096 port half; US5-7, US5-8, US5-9; D2, D3, P3; TM-19) — who may call
 * `quoteRequestCommandPort`, resolved from the container and run inside a real `TenantContext`:
 *
 *  - a customer acting for themselves (not an impersonation) is refused `403 FORBIDDEN` with no
 *    `details` on every method, and nothing is written — no quote, history, audit entry or
 *    notification, and no business number is consumed. The refusal is the port's own authorisation,
 *    so it holds with `product_visibility_rules` off (P3);
 *  - an administrator impersonating a customer is judged as that real administrator: a domestic one
 *    is refused an out-of-category line, an unrestricted one is not (regression pin, 9a-1);
 *  - the system and an API key act with the system scope: nothing is refused (regression pin, D2).
 */
describe('quoteRequestCommandPort callers (spec 202, T119)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  let port: QuoteRequestCommandPort;
  let quote: Quote;

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const count = async (table: string) => (await sql<{ n: number }>(`select count(*)::int as n from "${table}"`))[0]!.n;
  const footprint = async () => ({
    quotes: await count('quote_requests'),
    history: await count('quote_request_events'),
    audit: await count('audit_log_entries'),
    notifications: await count('quote_request_notifications'),
  });
  const sequenceOf = (businessId: string | null) => Number(/(\d+)(?!.*\d)/.exec(businessId ?? '')?.[1] ?? NaN);

  const createBody = (items: AdminCreateQuoteRequest['items']): AdminCreateQuoteRequest => ({
    organizationId: TEST_ORGANIZATION_ID,
    customerAccountId: TEST_CUSTOMER_ID,
    salesChannelId: fx.channelId,
    items,
  });
  const adminCreate = async (items: AdminCreateQuoteRequest['items']): Promise<Quote> => {
    const res = await h.app.inject({ method: 'POST', url: QR, cookies: ADMIN, payload: createBody(items) as never });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data as Quote;
  };
  const sharedQuote = async (items: AdminCreateQuoteRequest['items']): Promise<Quote> => {
    const created = await adminCreate(items);
    const res = await h.app.inject({
      method: 'POST',
      url: `${QR}/${created.id}/share`,
      cookies: ADMIN,
      headers: { 'if-match': `"${created.version}"` },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().data as Quote;
  };

  const customer = () =>
    resolveTenantContext({ kind: 'customer', customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID });
  const impersonatedBy = (adminUserId: string) =>
    resolveTenantContext({
      kind: 'customer',
      customerAccountId: TEST_CUSTOMER_ID,
      organizationId: TEST_ORGANIZATION_ID,
      impersonatorAdminUserId: adminUserId,
    });
  const apiKey = () => resolveTenantContext({ kind: 'api_key', apiKeyId: randomUUID() });

  const refusalOf = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      return error as { statusCode?: number; code?: string; details?: unknown };
    }
    throw new Error('expected a refusal');
  };

  /** Every method of the port, each with a well-formed input against the shared quote. */
  const methods = (): Array<[string, () => Promise<unknown>]> => [
    ['create', () => port.create(createBody([{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]))],
    ['update', () => port.update(quote.id, { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2 }] })],
    ['setCustomFieldValues', () => port.setCustomFieldValues(quote.id, async (current) => current)],
    ['assign', () => port.assign(quote.id, { adminUserId: TEST_ADMIN_ID })],
    ['approve', () => port.approve(quote.id, {})],
    ['cancel', () => port.cancel(quote.id, { reason: 'spec 202 T119' })],
    ['sendDocument', () => port.sendDocument(quote.id, { recipients: ['buyer@example.test'] })],
  ];

  const expectCustomerRefusedEverywhere = async () => {
    const before = await footprint();
    for (const [name, call] of methods()) {
      const refusal = await refusalOf(runWithTenantContext(customer(), call));
      expect(refusal, name).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
      expect(refusal.details, name).toBeUndefined();
    }
    expect(await footprint()).toEqual(before);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    port = h.container.resolve<QuoteRequestCommandPort>('quoteRequestCommandPort');
    quote = await sharedQuote([{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 }]);
  }, 5 * 60_000);

  afterAll(async () => {
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  describe('a customer context (US5-7, FR-095, TM-19)', () => {
    it('is refused 403 FORBIDDEN with no details on every method, and nothing is written', async () => {
      await expectCustomerRefusedEverywhere();
    });

    it('is refused before its input is read: an invalid input answers 403, not a validation error', async () => {
      const invalid: Array<[string, () => Promise<unknown>]> = [
        ['create', () => port.create({} as never)],
        ['update', () => port.update(quote.id, { items: 'not a list' } as never)],
        ['assign', () => port.assign(quote.id, { adminUserId: 'not-a-uuid' })],
        ['sendDocument', () => port.sendDocument(quote.id, { recipients: ['not an address'] })],
        ['cancel', () => port.cancel(quote.id, { reason: null }, { source: 'NOT A SOURCE' })],
      ];
      for (const [name, call] of invalid) {
        const refusal = await refusalOf(runWithTenantContext(customer(), call));
        expect(refusal, name).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
        expect(refusal.details, name).toBeUndefined();
      }
    });

    it('consumes no business number: the next operator create is numbered next', async () => {
      const first = await adminCreate([{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]);
      await refusalOf(runWithTenantContext(customer(), () => port.create(createBody([{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]))));
      const next = await adminCreate([{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]);
      expect(sequenceOf(next.businessId)).toBe(sequenceOf(first.businessId) + 1);
    });

    it.each(['deactivated', 'platform-unavailable'] as const)(
      'is refused the same with product_visibility_rules off (%s, P3)',
      async (axis) => {
        await withModuleOff(MODULE, axis, expectCustomerRefusedEverywhere);
      },
    );
  });

  describe('an administrator impersonating a customer (US5-8, regression pin)', () => {
    it('a domestic administrator is refused an out-of-category line on create and update', async () => {
      const before = await count('quote_requests');
      const created = await refusalOf(
        runWithTenantContext(impersonatedBy(fx.restricted.adminUserId), () =>
          port.create(createBody([{ productId: SEED_PRODUCT_102_ID, quantity: 1 }])),
        ),
      );
      expect(created).toMatchObject({ statusCode: 422, code: 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY', details: [{ path: 'items.0' }] });
      expect(await count('quote_requests')).toBe(before);

      const target = await sharedQuote([{ productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 }]);
      const patch: AdminPatchQuoteRequest = {
        items: [
          { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
          { productId: SEED_PRODUCT_102_ID, quantity: 1, agreedUnitPrice: 1 },
        ],
      };
      const updated = await refusalOf(
        runWithTenantContext(impersonatedBy(fx.restricted.adminUserId), () => port.update(target.id, patch)),
      );
      expect(updated).toMatchObject({ statusCode: 422, code: 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY', details: [{ path: 'items.1' }] });
    });

    it('an unrestricted administrator adds the same lines', async () => {
      const created = await runWithTenantContext(impersonatedBy(TEST_ADMIN_ID), () =>
        port.create(createBody([{ productId: SEED_PRODUCT_102_ID, quantity: 1 }])),
      );
      expect(created.id).toBeTruthy();

      const target = await sharedQuote([{ productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 }]);
      const updated = await runWithTenantContext(impersonatedBy(TEST_ADMIN_ID), () =>
        port.update(target.id, {
          items: [
            { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
            { productId: SEED_PRODUCT_102_ID, quantity: 1, agreedUnitPrice: 1 },
          ],
        }),
      );
      expect(updated.id).toBe(target.id);
    });
  });

  describe('the system and an API key act with the system scope (US5-9 port half, D2, regression pin)', () => {
    it('a worker under withSystemScope creates with an out-of-category product', async () => {
      const created = await withSystemScope('spec 202 T119: a worker', () =>
        port.create(createBody([{ productId: SEED_PRODUCT_102_ID, quantity: 1 }])),
      );
      expect(created.id).toBeTruthy();
    });

    it('an API-key context creates with an out-of-category product', async () => {
      const created = await runWithTenantContext(apiKey(), () =>
        port.create(createBody([{ productId: SEED_PRODUCT_102_ID, quantity: 1 }])),
      );
      expect(created.id).toBeTruthy();
    });
  });
});
