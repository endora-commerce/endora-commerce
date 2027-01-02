import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CartPlacementApplyPort } from '../../../../packages/modules/carts/src/ports/index.js';
import { connectionPool } from '../../helpers/connection-pool.js';
import { Address, Cart, CartItem, CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { SEED_DELIVERY_METHOD_ID, SEED_PAYMENT_METHOD_ID, topUpStock } from '../../helpers/seed-commerce.js';
import { clearProductReviews } from '../../helpers/seed-product-reviews.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

interface Buyer {
  readonly cookie: string;
  readonly delivery: string;
  readonly billing: string;
}

/** Many orders, and carts sent as quote requests, at the same moment: `ConnectionTurns` of `carts`. */
describe('orders — more placements at once than the pool has connections', () => {
  let h: BackendServerHandle;
  let atOnce: number;
  const cookies: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
    atOnce = (await connectionPool(h.em())).max + 2;
  }, 60_000);
  afterAll(async () => {
    for (const cookie of cookies) delete CUSTOMER_COOKIES[cookie];
    await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  /** A customer of an organization of their own, with addresses and one line in the cart. */
  async function buyer(): Promise<Buyer> {
    const em = h.em();
    const [organizationId, customerAccountId, delivery, billing, cartId] = Array.from({ length: 5 }, () => randomUUID()) as [
      string, string, string, string, string,
    ];
    const place = { street: 's 1', city: 'Warszawa', postalCode: '00-901', country: 'PL' };
    await em
      .persist(
        em.create(Organization, {
          id: organizationId,
          name: `Buyer ${organizationId}`,
          taxId: `X${organizationId.slice(0, 13)}`,
          status: 'active',
          vatStatus: 'vat_payer',
          registeredAddress: place,
        } as never),
      )
      .flush();
    await bindOrganizationsToFixtureChannelsSql(em, [organizationId]);
    await em
      .persist(
        em.create(CustomerAccount, {
          id: customerAccountId,
          organizationId,
          email: `${customerAccountId}@example.com`,
          passwordHash: 'x',
          firstName: 'A',
          lastName: 'B',
          organizationRoleId: await predefinedRoleIdOf(em, organizationId, 'administrator'),
          emailVerifiedAt: new Date(),
        } as never),
      )
      .flush();
    for (const [id, kind] of [[delivery, 'delivery'], [billing, 'billing']]) {
      em.persist(em.create(Address, { id, organizationId, kind, recipientName: 'A', isDefault: true, ...place } as never));
    }
    em.persist(
      em.create(Cart, {
        id: cartId,
        customerAccountId,
        organizationId,
        status: 'active',
        salesChannelId: await systemDefaultSalesChannelId(em),
      } as never),
    );
    await em.flush();
    await em
      .persist(em.create(CartItem, { cartId, productId: SEED_PRODUCT_101_ID, quantity: 1, unitPrice: '19.99', currency: 'PLN' } as never))
      .flush();
    const cookie = `stub-${customerAccountId}`;
    cookies.push(cookie);
    CUSTOMER_COOKIES[cookie] = { customerAccountId, organizationId };
    return { cookie, delivery, billing };
  }
  const buyers = async (count: number) => {
    const all: Buyer[] = [];
    for (let i = 0; i < count; i += 1) all.push(await buyer());
    return all;
  };

  const post = (url: string, one: Buyer, payload: Record<string, unknown>) =>
    h.app.inject({
      method: 'POST',
      url,
      cookies: { b2b_session: one.cookie },
      headers: { 'content-type': 'application/json' },
      payload,
    });
  const order = (one: Buyer, override: Record<string, unknown> = {}) =>
    post('/api/v1/orders', one, {
      deliveryAddressId: one.delivery,
      billingAddressId: one.billing,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      ...override,
    });
  const readCart = (one: Buyer) => h.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: { b2b_session: one.cookie } });

  /** The answers' statuses, or that there were none: a pool whose holders wait for each other never answers. */
  const statusesOf = (requests: Array<ReturnType<typeof post>>) =>
    Promise.race([
      Promise.all(requests).then((all) => all.map((one) => one.statusCode)),
      new Promise<string>((resolve) => setTimeout(() => resolve('not answered within 30 s'), 30_000).unref()),
    ]);

  it('places every order, and answers a cart read meanwhile', async () => {
    const [reader, ...all] = await buyers(atOnce + 1);
    const placing = statusesOf(all.map((one) => order(one)));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await statusesOf([readCart(reader!)])).toEqual([200]);
    expect(await placing).toEqual(all.map(() => 201));
  }, 90_000);

  it('answers orders and carts sent as quote requests together', async () => {
    const all = await buyers(atOnce);
    const answers = await statusesOf(
      all.map((one, i) => (i % 2 === 0 ? order(one) : post('/api/v1/cart/convert-to-quote-request', one, {}))),
    );
    expect(answers).toEqual(all.map((_, i) => (i % 2 === 0 ? 201 : 200)));
  }, 90_000);

  it('gives the turn back after a refusal', async () => {
    const all = await buyers(atOnce);
    // Refused inside the placement's transaction.
    const refusals = all.map((one) => order(one, { deliveryMethodId: randomUUID() }));
    expect(await statusesOf(refusals)).toEqual(all.map(() => 400));
    expect(((await refusals[0]!).json() as { error: { code: string } }).error.code).toBe('ORDER_DELIVERY_METHOD_UNAVAILABLE');
    expect(await statusesOf(all.map((one) => order(one)))).toEqual(all.map(() => 201));
  }, 120_000);

  it('says that nothing was ordered when no turn comes in time, and places the order later', async () => {
    const port = (h.container.cradle as unknown as { cartPlacementApplyPort: CartPlacementApplyPort }).cartPlacementApplyPort;
    let done!: () => void;
    const held = new Promise<void>((resolve) => (done = resolve));
    const holding = Array.from({ length: atOnce }, () => port.inTurn(() => held).catch(() => undefined));
    const one = await buyer();
    const res = await order(one);
    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: unknown }).error).toMatchObject({
      code: 'VERSION_CONFLICT',
      message: expect.stringContaining('Nothing was ordered or sent'),
      details: { code: 'checkout_busy' },
    });
    done();
    await Promise.all(holding);
    expect(await statusesOf([order(one)])).toEqual([201]);
  }, 60_000);

  // What stands behind the turns, and behind every request that takes none: `DATABASE_CONNECTION_WAIT_MS`.
  it.each([
    ['orders with no turns', (one: Buyer) => order(one)],
    [
      'product reviews',
      (one: Buyer) => post('/api/v1/product-reviews', one, { productId: SEED_PRODUCT_101_ID, rating: 5, title: 'Good', body: 'It does its job.' }),
    ],
  ] as const)('answers every request when the connections run out, and the next one: %s', async (_what, send) => {
    const all = await buyers(atOnce);
    const { used } = await connectionPool(h.em());
    const pool = (await h.em().getConnection().getNativeClient()) as unknown as { options: { connectionTimeoutMillis: number } };
    const wait = pool.options.connectionTimeoutMillis;
    const applyPort = h.container.cradle['cartPlacementApplyService'] as CartPlacementApplyPort;
    applyPort.inTurn = (place) => place();
    pool.options.connectionTimeoutMillis = 2_000;
    try {
      const answers = await Promise.all(all.map((one) => send(one)));
      const statuses = answers.map((answer) => answer.statusCode);
      expect(statuses.filter((status) => status !== 201 && status !== 503)).toEqual([]);
      for (const answer of answers) {
        if (answer.statusCode === 503) {
          expect((answer.json() as { error: { code: string } }).error.code).toBe('DATABASE_BUSY');
          expect(answer.headers['retry-after']).toBe('10');
        }
      }
    } finally {
      pool.options.connectionTimeoutMillis = wait;
      delete (applyPort as Partial<CartPlacementApplyPort>).inTurn;
    }
    expect(used()).toBe(0);
    expect((await readCart(all[0]!)).statusCode).toBe(200);
  }, 30_000);
});
