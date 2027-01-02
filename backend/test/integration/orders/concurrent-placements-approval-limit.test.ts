import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCartOrganization, type CartFixtureActor, type CartFixtureOrganization } from '../../helpers/cart-approval-roles.js';
import { connectionPool } from '../../helpers/connection-pool.js';
import { promotionServiceFor } from '../../helpers/promotion-service.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { SEED_DELIVERY_METHOD_ID, SEED_PAYMENT_METHOD_ID, topUpStock } from '../../helpers/seed-commerce.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

type Channel = 'pl_retail' | 'default';
interface CartAnswer {
  id: string;
  approvalStatus: string;
  grandTotal: { amount: number };
}

/** An order or its refusal, as `201` or `409 ORDER_CART_APPROVAL_REQUIRED`. */
const PLACED = '201';
const NEEDS_APPROVAL = '409 ORDER_CART_APPROVAL_REQUIRED';

/** Many orders at the same moment in an Organization whose limit decides which of them need an approval. */
describe('orders — placements at once under an approval limit', () => {
  let h: BackendServerHandle;
  let org: CartFixtureOrganization;
  let addressId: string;
  let poolMax: number;
  let used: () => number;
  let members: CartFixtureActor[];
  let one: CartFixtureActor;

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
    h.em().getConnection().execute(query, params) as Promise<T[]>;

  const call = (who: CartFixtureActor, channel: Channel, method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) =>
    h.app.inject({
      method,
      url,
      cookies: { b2b_session: who.cookie },
      headers: { 'x-sales-channel': channel, 'accept-language': 'en', ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { payload } : {}),
    });
  type Answer = Awaited<ReturnType<typeof call>>;
  async function ok<T>(res: ReturnType<typeof call>): Promise<T> {
    const answer = await res;
    expect(answer.statusCode, answer.body).toBeLessThan(300);
    return (answer.json() as { data: T }).data;
  }
  const readCart = (who: CartFixtureActor, channel: Channel) => ok<CartAnswer>(call(who, channel, 'GET', '/api/v1/cart'));
  const add = (who: CartFixtureActor, channel: Channel, quantity: number) =>
    call(who, channel, 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity });
  const place = (who: CartFixtureActor, channel: Channel) =>
    call(who, channel, 'POST', '/api/v1/orders', {
      deliveryAddressId: addressId,
      billingAddressId: addressId,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
    });
  const setLimit = (amount: number) =>
    ok(
      call(org.actors['approver']!, 'pl_retail', 'PUT', '/api/v1/organization/cart-approval-limit', {
        limit: { amount: Number(amount.toFixed(2)), currency: 'PLN' },
      }),
    );

  /** An open cart holding exactly `quantity`, in no approval and with no coupon. */
  async function cartOf(who: CartFixtureActor, channel: Channel, quantity: number): Promise<CartAnswer> {
    await sql(
      `delete from "cart_items" where "cart_id" in (select "id" from "carts" where "customer_account_id" = ? and "status" = 'active')`,
      [who.id],
    );
    await sql(
      `update "carts" set "approval_status" = 'not_required', "applied_promotion_code" = null where "customer_account_id" = ? and "status" = 'active'`,
      [who.id],
    );
    await ok(add(who, channel, quantity));
    return readCart(who, channel);
  }

  const label = (answer: Answer): string =>
    answer.statusCode < 300
      ? String(answer.statusCode)
      : `${answer.statusCode} ${(answer.json() as { error: { code: string } }).error.code}`;
  /** Every answer, or that some never came. */
  const answersOf = async (requests: Array<ReturnType<typeof call>>): Promise<string[] | string> => {
    let timer: NodeJS.Timeout | undefined;
    const answers = await Promise.race([
      Promise.all(requests).then((all) => all.map(label)),
      new Promise<string>((resolve) => (timer = setTimeout(() => resolve('not answered within 30 s'), 30_000))),
    ]);
    clearTimeout(timer);
    return answers;
  };

  /** What was ordered from the cart: the orders' goods, and the automatic approvals its history holds. */
  const orderedFrom = async (cartId: string) => ({
    ...(await sql<{ status: string; ordered: boolean }>(
      `select "status", "completed_order_id" is not null as "ordered" from "carts" where "id" = ?`,
      [cartId],
    ))[0]!,
    granted: await sql<{ limit: string; amount: string }>(
      `select "metadata"->>'limit' as "limit", "metadata"->>'amount' as "amount"
         from "cart_audit_entries" where "cart_id" = ? and "action" = 'approval_auto_granted'`,
      [cartId],
    ),
  });
  const ordersOf = async (who: CartFixtureActor) =>
    (await sql<{ count: string }>(`select count(*)::text as "count" from "orders" where "placed_by_customer_account_id" = ?`, [who.id]))[0]!.count;

  beforeAll(async () => {
    h = await setupBackendServer();
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
    const pool = await connectionPool(h.em());
    poolMax = pool.max;
    used = () => pool.used();
    const names = Array.from({ length: poolMax * 2 }, (_, i) => `member${i}`);
    org = await seedCartOrganization(h, {
      label: 'Limit at once',
      approvalRequired: true,
      members: { approver: 'administrator', ...Object.fromEntries(names.map((name) => [name, 'member' as const])) },
      channels: ['pl_retail', 'default'],
    });
    members = names.map((name) => org.actors[name]!);
    one = members[0]!;
    addressId = (
      await ok<{ id: string }>(
        call(org.actors['approver']!, 'pl_retail', 'POST', '/api/v1/organizations/mine/addresses', {
          kind: 'delivery',
          recipientName: 'Limit at once',
          street: 'ul. Limitu 1',
          city: 'Warszawa',
          postalCode: '00-775',
          country: 'PL',
          isDefault: true,
        }),
      )
    ).id;
  }, 90_000);
  afterAll(async () => {
    org.release();
    await teardownBackendServer(h);
  });

  it.each(['pl_retail', 'default'] as const)(
    'of one buyer’s two carts placed at the same moment only the one within the limit is ordered (within: %s)',
    async (within) => {
      const over = within === 'default' ? 'pl_retail' : 'default';
      for (let round = 0; round < 5; round += 1) {
        const small = await cartOf(one, within, 1);
        await ok(add(one, over, 3));
        const large = await readCart(one, over);
        expect(large.id).not.toBe(small.id);
        expect(large.grandTotal.amount).toBeGreaterThan(small.grandTotal.amount);
        await setLimit(small.grandTotal.amount);
        const before = Number(await ordersOf(one));

        const requests = round % 2 === 0 ? [place(one, within), place(one, over)] : [place(one, over), place(one, within)];
        const answers = await answersOf(requests);
        expect(answers).toEqual(round % 2 === 0 ? [PLACED, NEEDS_APPROVAL] : [NEEDS_APPROVAL, PLACED]);

        const net = small.grandTotal.amount.toFixed(2);
        expect(await orderedFrom(small.id)).toEqual({ status: 'completed', ordered: true, granted: [{ limit: net, amount: net }] });
        expect(await orderedFrom(large.id)).toEqual({ status: 'active', ordered: false, granted: [] });
        expect(Number(await ordersOf(one))).toBe(before + 1);
      }
    },
    60_000,
  );

  it('one cart placed several times at the same moment gives one order and one automatic approval', async () => {
    const cart = await cartOf(one, 'pl_retail', 1);
    await setLimit(cart.grandTotal.amount);
    const before = Number(await ordersOf(one));
    const answers = await answersOf(Array.from({ length: 5 }, () => place(one, 'pl_retail')));
    expect(answers).toHaveLength(5);
    expect([answers].flat().filter((answer) => answer === PLACED)).toHaveLength(1);
    expect([answers].flat().filter((answer) => answer !== PLACED && !/^4\d\d /.test(answer))).toEqual([]);
    expect(Number(await ordersOf(one))).toBe(before + 1);
    expect((await orderedFrom(cart.id)).granted).toHaveLength(1);
  }, 60_000);

  it('a line added while the order is placed never takes the order over the limit', async () => {
    for (let round = 0; round < 10; round += 1) {
      const cart = await cartOf(one, 'pl_retail', 1);
      await setLimit(cart.grandTotal.amount);
      const placing = place(one, 'pl_retail');
      // Later in each round, so the change meets a different point of the order.
      await new Promise((resolve) => setTimeout(resolve, round * 8));
      const answers = await answersOf([placing, add(one, 'pl_retail', 2)]);
      expect(answers, `round ${round}`).toHaveLength(2);
      const net = cart.grandTotal.amount.toFixed(2);
      if (answers[0] === PLACED) {
        const [order] = await sql<{ quantity: string }>(
          `select sum(i."quantity")::int::text as "quantity" from "order_items" i join "carts" c on c."completed_order_id" = i."order_id" where c."id" = ?`,
          [cart.id],
        );
        expect(order).toEqual({ quantity: '1' });
        expect((await orderedFrom(cart.id)).granted).toEqual([{ limit: net, amount: net }]);
      } else {
        expect(answers[0]).toMatch(/^409 /);
        expect((await orderedFrom(cart.id)).ordered).toBe(false);
      }
    }
  }, 90_000);

  it('answers more orders than the pool has connections: those within the limit are placed, the others refused', async () => {
    const carts: CartAnswer[] = [];
    for (const [i, who] of members.entries()) carts.push(await cartOf(who, 'pl_retail', i % 2 === 0 ? 1 : 3));
    await setLimit(carts[0]!.grandTotal.amount);
    const answers = await answersOf(members.map((who) => place(who, 'pl_retail')));
    expect(answers).toEqual(members.map((_, i) => (i % 2 === 0 ? PLACED : NEEDS_APPROVAL)));
    for (const [i, cart] of carts.entries()) {
      const { ordered, granted } = await orderedFrom(cart.id);
      expect({ ordered, granted: granted.length }).toEqual({ ordered: i % 2 === 0, granted: i % 2 === 0 ? 1 : 0 });
    }
    expect(used()).toBe(0);
  }, 90_000);

  it('answers more approved carts than the pool has connections when their coupon stops counting', async () => {
    const code = `ATONCE${randomUUID().slice(0, 8)}`.toUpperCase();
    const { id: promotionId } = await promotionServiceFor(h).upsert({
      code,
      name: code,
      priority: 1_000_000,
      stopFurther: true,
      action: { type: 'percentage_off_cart', percent: 10 },
      rule: { kind: 'all' },
    });
    await sql(
      `update "sales_channel_promotions" set "sales_channel_id" = (select "id" from "sales_channels" where "code" = 'pl_retail') where "promotion_id" = ?`,
      [promotionId],
    );
    await setLimit(0.01);
    const carts: CartAnswer[] = [];
    for (const who of members) {
      const cart = await cartOf(who, 'pl_retail', 1);
      await ok(call(who, 'pl_retail', 'POST', '/api/v1/cart/coupon', { code }));
      await ok(call(who, 'pl_retail', 'POST', '/api/v1/cart/submit-for-approval'));
      await ok(call(org.actors['approver']!, 'pl_retail', 'POST', `/api/v1/organization/carts/${cart.id}/approve`, {}));
      carts.push(cart);
    }
    await setLimit(carts[0]!.grandTotal.amount);
    await sql(`update "promotions" set "valid_until" = '2020-01-01' where "id" = ?`, [promotionId]);

    const started = Date.now();
    const answers = await answersOf(members.map((who) => call(who, 'pl_retail', 'GET', '/api/v1/cart')));
    expect({ answers, slow: Date.now() - started > 10_000 }).toEqual({ answers: members.map(() => '200'), slow: false });
    expect(used()).toBe(0);
    // The limit covers each of them now, so nobody is asked again.
    const left = await sql<{ status: string; count: string }>(
      `select "approval_status" as "status", count(*)::text as "count" from "carts" where "id" = any(?::uuid[]) group by 1`,
      [`{${carts.map((cart) => cart.id).join(',')}}`],
    );
    expect(left).toEqual([{ status: 'not_required', count: String(members.length) }]);
  }, 120_000);
});
