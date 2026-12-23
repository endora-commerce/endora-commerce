import { describe, expect, it } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { OrderReadService } from './order-read-port.js';

/**
 * `specs/215-product-reviews/` T035 (contracts/ports-and-events.md §1) — the shape of
 * `OrderReadPort.listPurchasesOfProductForCustomer` as `orders` asks its tables: the candidate
 * orders in one read under the `findByIdForCustomer` rule (`OrderAccessService`), and their lines
 * of the product in one read by those order ids. What the predicates select on real rows — the
 * roll-up subtree, a variant line, each payment status — is held on Postgres by
 * `backend/test/integration/orders/order-read-port-product-purchases.test.ts`.
 */
const ORG = '00000000-0000-4000-8000-0000000000a1';
const MEMBER = '00000000-0000-4000-8000-0000000000a2';
const VIEWER = '00000000-0000-4000-8000-0000000000a3';
const PRODUCT = '00000000-0000-4000-8000-0000000000a4';
const O1 = '00000000-0000-4000-8000-0000000000b1';
const O2 = '00000000-0000-4000-8000-0000000000b2';
const CUT_OFF = new Date('2026-12-20T12:00:00.000Z');

interface Read {
  entity: string;
  where: Record<string, unknown>;
  options: Record<string, unknown> | undefined;
}

function harness() {
  const reads: Read[] = [];
  const em = {
    find: async (entity: { name: string }, where: Record<string, unknown>, options?: Record<string, unknown>) => {
      reads.push({ entity: entity.name, where, options });
      if (entity.name === 'Order') {
        return [
          { id: O2, placedAt: new Date('2026-12-19T10:00:00.000Z'), paymentStatus: 'refunded' },
          { id: O1, placedAt: new Date('2026-12-18T10:00:00.000Z'), paymentStatus: 'paid' },
        ];
      }
      if (entity.name === 'OrderItem') {
        return [
          { id: 'i-1', orderId: O1, quantity: 2 },
          { id: 'i-2', orderId: O2, quantity: 1 },
          { id: 'i-3', orderId: O2, quantity: 4 },
        ];
      }
      return [];
    },
  };
  const permissions = {
    can: async ({ customerAccountId }: { customerAccountId: string }, code: string) =>
      code === 'orders.view_organization' && customerAccountId === VIEWER,
  };
  const port = new OrderReadService(() => em as never, permissions as never, () => ({}) as never);
  return { port, reads };
}

const options = { placedAtOrBefore: CUT_OFF, limit: 20 };

describe('OrderReadService.listPurchasesOfProductForCustomer — the reads (215 T035)', () => {
  it('reads the candidates newest first, bounded, cancelled and unpaid excluded, then their lines of the product', async () => {
    const { port, reads } = harness();
    const purchases = await withSystemScope('test: the read port under a system scope', () =>
      port.listPurchasesOfProductForCustomer({ customerAccountId: MEMBER, organizationId: ORG }, PRODUCT, {
        placedAtOrBefore: CUT_OFF,
        limit: 5,
      }),
    );

    expect(reads.map((r) => r.entity)).toEqual(['Order', 'OrderItem']);
    const [orders, lines] = reads as [Read, Read];
    expect(orders.where).toMatchObject({
      placedAt: { $lte: CUT_OFF },
      status: { $ne: 'cancelled' },
      paymentStatus: { $in: ['paid', 'deferred'] },
    });
    expect(orders.where['id']).toHaveProperty('$in');
    expect(orders.options).toMatchObject({ orderBy: { placedAt: 'desc', id: 'desc' }, limit: 5 });
    expect(lines.where).toEqual({ orderId: { $in: [O2, O1] }, productId: PRODUCT });

    expect(purchases).toEqual([
      {
        orderId: O2,
        placedAt: new Date('2026-12-19T10:00:00.000Z'),
        refunded: true,
        lines: [
          { orderItemId: 'i-2', quantity: 1 },
          { orderItemId: 'i-3', quantity: 4 },
        ],
      },
      { orderId: O1, placedAt: new Date('2026-12-18T10:00:00.000Z'), refunded: false, lines: [{ orderItemId: 'i-1', quantity: 2 }] },
    ]);
  });

  it('asks for orders refunded as a whole only when the caller does', async () => {
    const { port, reads } = harness();
    await withSystemScope('test', () =>
      port.listPurchasesOfProductForCustomer({ customerAccountId: MEMBER, organizationId: ORG }, PRODUCT, {
        ...options,
        includeRefunded: true,
      }),
    );
    expect(reads[0]!.where).toMatchObject({ paymentStatus: { $in: ['paid', 'deferred', 'refunded'] } });
  });

  it('answers one named order by the same terms, and nothing for a name that is no id', async () => {
    const { port, reads } = harness();
    const customer = { customerAccountId: MEMBER, organizationId: ORG };
    await withSystemScope('test', () => port.listPurchasesOfProductForCustomer(customer, PRODUCT, { ...options, orderId: O1 }));
    expect(reads[0]!.where).toMatchObject({ organizationId: ORG, placedByCustomerAccountId: MEMBER, id: { $eq: O1, $in: expect.anything() } });
    const before = reads.length;
    expect(await withSystemScope('test', () => port.listPurchasesOfProductForCustomer(customer, PRODUCT, { ...options, orderId: 'nobody' }))).toEqual([]);
    expect(reads).toHaveLength(before);
  });

  it('pins a member without orders.view_organization to the orders they placed', async () => {
    const { port, reads } = harness();
    await withSystemScope('test', () =>
      port.listPurchasesOfProductForCustomer({ customerAccountId: MEMBER, organizationId: ORG }, PRODUCT, options),
    );
    expect(reads[0]!.where).toMatchObject({ organizationId: ORG, placedByCustomerAccountId: MEMBER });
  });

  it('pins a holder of orders.view_organization to their Organization when the ambient scope is not theirs', async () => {
    // `findByIdForCustomer`'s rule leaves a holder's Organization to the tenant filter; under a
    // system scope that filter reaches every Organization, so a list read pins it.
    const { port, reads } = harness();
    await withSystemScope('test', () =>
      port.listPurchasesOfProductForCustomer({ customerAccountId: VIEWER, organizationId: ORG }, PRODUCT, options),
    );
    expect(reads[0]!.where).toMatchObject({ organizationId: ORG });
    expect(reads[0]!.where).not.toHaveProperty('placedByCustomerAccountId');
  });

  it('reads no lines when no order qualifies', async () => {
    const entities: string[] = [];
    const em = {
      find: async (entity: { name: string }) => {
        entities.push(entity.name);
        return [];
      },
    };
    const port = new OrderReadService(() => em as never, { can: async () => false } as never, () => ({}) as never);
    expect(
      await withSystemScope('test', () =>
        port.listPurchasesOfProductForCustomer({ customerAccountId: MEMBER, organizationId: ORG }, PRODUCT, options),
      ),
    ).toEqual([]);
    expect(entities).toEqual(['Order']);
  });

  it('answers nothing, without a read, for a product id that is not a uuid', async () => {
    const { port, reads } = harness();
    expect(
      await port.listPurchasesOfProductForCustomer({ customerAccountId: MEMBER, organizationId: ORG }, 'not-a-uuid', options),
    ).toEqual([]);
    expect(reads).toEqual([]);
  });

  it.each([0, 21, -1, 1.5, Number.NaN])('refuses a limit of %s, outside 1–20, before any read', async (limit) => {
    const { port, reads } = harness();
    await expect(
      port.listPurchasesOfProductForCustomer({ customerAccountId: MEMBER, organizationId: ORG }, PRODUCT, {
        placedAtOrBefore: CUT_OFF,
        limit,
      }),
    ).rejects.toBeInstanceOf(RangeError);
    expect(reads).toEqual([]);
  });

  it('refuses a cut-off that is not a date, before any read', async () => {
    const { port, reads } = harness();
    await expect(
      port.listPurchasesOfProductForCustomer({ customerAccountId: MEMBER, organizationId: ORG }, PRODUCT, {
        placedAtOrBefore: new Date('nope'),
        limit: 20,
      }),
    ).rejects.toBeInstanceOf(RangeError);
    expect(reads).toEqual([]);
  });
});
