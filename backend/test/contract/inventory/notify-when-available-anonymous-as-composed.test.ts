import { notifyWhenAvailableResponseSchema } from '@endora-commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AvailabilityNotification, Product } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * Issue #87 — with `anonymousAsComposed`, the harness resolves a request with no
 * customer the way the composed application does, so the anonymous path of a
 * route is reachable from a route test.
 *
 * By default `test-server.ts`'s `customerContextResolver` and
 * `customerAccountIdResolver` answer the shared test customer for an anonymous
 * request. `availability-notification-attribution.test.ts` records the cost: the
 * storefront notify route reaches its guest branch through
 * `resolveCustomerContext` *throwing*, the default resolver never throws, so an
 * anonymous subscribe through the route writes a row owned by `TEST_CUSTOMER_ID`
 * and that file has to assert the ownerless half one layer in, on the service.
 *
 * This file sets the opt-in and asserts the same outcome at the route — the
 * row owned by nobody, as production writes it — and that a signed-in buyer is
 * still resolved as one, so the opt-in narrows the substitution to the
 * anonymous actor and nothing else.
 */
describe('the notify-when-available guest path, with the anonymous actor resolved as composed', () => {
  let h: BackendServerHandle;
  let productId: string;
  let channelCode: string;

  beforeAll(async () => {
    h = await setupBackendServer({ anonymousAsComposed: true });
    const em = h.em();
    // Out of stock by construction — no `stock_levels` row at all — so the
    // subscribe is not refused with `PRODUCT_IN_STOCK` whatever other files do
    // to the seed catalogue's stock.
    const stamp = Date.now();
    const product = em.create(Product, {
      sku: `ANON-NOTIFY-${stamp}`,
      slug: `anon-notify-${stamp}`,
      type: 'simple',
      status: 'active',
      name: 'Anonymous notify probe product',
      description: 'Out of stock, so the notify-me path is reachable.',
      visibility: 'public',
      attributeValues: { defaultPrice: 10 },
    });
    await em.persist(product).flush();
    productId = product.id;

    // `subscribe` narrows against the request's channel (issue #259), so the
    // product is bound to the default channel the way production binds it.
    const systemDefault = await em.findOneOrFail(SalesChannel, { systemDefault: true });
    channelCode = systemDefault.code;
    await em
      .getConnection()
      .execute(
        `insert into sales_channel_products (sales_channel_id, product_id) values (?,?) ` +
          `on conflict (sales_channel_id, product_id) do nothing`,
        [systemDefault.id, productId],
      );
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  let seq = 0;
  const freshEmail = (): string => `anon-as-composed-${Date.now()}-${seq++}@example.com`;

  const request = (email: string, cookies: Record<string, string> = {}) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/inventory/notify-when-available',
      // Pinned, so two whole answers can be compared.
      headers: { 'x-request-id': 'notify-when-available' },
      cookies,
      payload: { productId, email },
    });

  const rowsOf = async (email: string): Promise<AvailabilityNotification[]> => {
    h.em().clear();
    return h.em().find(AvailabilityNotification, { productId, email });
  };

  const subscribe = async (cookies: Record<string, string>): Promise<AvailabilityNotification> => {
    const email = freshEmail();
    const res = await request(email, cookies);
    expect(res.statusCode, res.body).toBe(202);
    const rows = await rowsOf(email);
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };

  /** Status, body and headers; `date` is the one header that differs by definition. */
  const wholeAnswer = (res: Awaited<ReturnType<typeof request>>) => {
    const { date: _date, ...headers } = res.headers as Record<string, unknown>;
    return { statusCode: res.statusCode, body: res.body, headers };
  };

  it('writes an anonymous subscription owned by nobody, as production does', async () => {
    const row = await subscribe({});

    // `forceUndefined` reads a `NULL` back as `undefined`; normalised so the
    // matcher cannot pass on either value.
    expect(row.customerAccountId ?? null).toBeNull();
    expect(row.organizationId ?? null).toBeNull();
  });

  it('still resolves a signed-in buyer as that buyer', async () => {
    const row = await subscribe({ b2b_session: 'stub-customer-session' });

    expect(row.customerAccountId).toBe(TEST_CUSTOMER_ID);
    expect(row.organizationId).toBe(TEST_ORGANIZATION_ID);
  });

  it('confirms the request with what the caller sent, and nothing else', async () => {
    const res = await request(freshEmail());

    expect(res.statusCode, res.body).toBe(202);
    const { data } = res.json() as { data: unknown };
    expect(data).toEqual({ productId, variantId: null, salesChannelCode: channelCode });
    expect(notifyWhenAvailableResponseSchema.strict().parse(data)).toEqual(data);
  });

  it.each([
    ['a guest', {}],
    ['a signed-in customer', { b2b_session: 'stub-customer-session' }],
  ])('answers a guest the same whether or not %s asked for that address before', async (_who, cookies: Record<string, string>) => {
    const asked = freshEmail();
    expect((await request(asked, cookies)).statusCode).toBe(202);
    const [before] = await rowsOf(asked);

    const repeated = await request(asked);
    const first = await request(freshEmail());

    expect(first.statusCode, first.body).toBe(202);
    expect(wholeAnswer(repeated)).toEqual(wholeAnswer(first));
    // The earlier request stands as it was: not doubled, not refreshed, not handed over.
    const after = await rowsOf(asked);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      id: before!.id,
      requestedAt: before!.requestedAt,
      customerAccountId: before!.customerAccountId,
      status: 'queued',
    });
  });
});
