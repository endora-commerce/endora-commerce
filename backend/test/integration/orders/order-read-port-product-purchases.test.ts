import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderReadPort } from '@endora-commerce/contracts';
import { resolveTenantContext } from '@endora-commerce/platform/composition';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';
import { predefinedRoleIdOf, seedMemberWithPermissions } from '../../helpers/seed-organization-roles.js';
import { CustomerAccount, Order, OrderItem, Organization } from '../../helpers/package-entities.js';
import { OrganizationTreeService } from '../../../../packages/modules/organizations/src/backend/services/organization-tree-service.js';

/**
 * `specs/215-product-reviews/` T035 (contracts/ports-and-events.md §1; research R-5, ruling S2) —
 * `OrderReadPort.listPurchasesOfProductForCustomer`, resolved from the container and run on
 * PostgreSQL under the customer's own tenant context, as a storefront request would.
 *
 * It answers the orders the customer may read under `findByIdForCustomer`'s rule — their own, or,
 * with `orders.view_organization`, every order of their Organization and of its roll-up subtree —
 * that hold a line of the product (itself or a variant), are not cancelled, are `paid` or
 * `deferred`, and were placed no later than the cut-off; newest first, at most `limit`.
 *
 * Organizations, accounts and the product id are this file's own:
 *
 *   ORG (flat):    placer (Member), plain (Member), viewer (custom role holding the code);
 *   HEAD → BRANCH: headViewer (holding the code, roll-up on), headPlain (Member, roll-up on) in
 *                  HEAD; branchPlacer in BRANCH;
 *   OTHER:         otherPlacer.
 */

let seq = 0;
async function makeRootOrg(em: EntityManager, name: string): Promise<Organization> {
  seq += 1;
  const org = em.create(Organization, {
    name,
    taxId: `PL215T035${String(seq).padStart(5, '0')}`,
    status: 'active',
    vatStatus: 'vat_payer',
    registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
  });
  await em.persist(org).flush();
  await bindOrganizationsToFixtureChannelsSql(em, [org.id]);
  org.path = `/${org.id}/`;
  await em.flush();
  return org;
}

async function makeAccount(
  em: EntityManager,
  organizationId: string,
  options: { rollup?: boolean } = {},
): Promise<string> {
  const account = em.create(CustomerAccount, {
    organizationId,
    email: `t035-${randomUUID()}@example.com`,
    passwordHash: 'x',
    firstName: 'T035',
    lastName: 'Buyer',
    organizationRoleId: await predefinedRoleIdOf(em, organizationId, 'member'),
    subtreeRollupEnabled: options.rollup ?? false,
    emailVerifiedAt: new Date(),
  });
  await em.persist(account).flush();
  return account.id;
}

type PaymentStatus = Order['paymentStatus'];

describe('OrderReadPort.listPurchasesOfProductForCustomer (215 T035)', () => {
  let h: BackendServerHandle;
  const PRODUCT = randomUUID();
  const VARIANT = randomUUID();
  const OTHER_PRODUCT = randomUUID();
  const CUT_OFF = new Date('2026-12-20T12:00:00.000Z');
  const ids = { org: '', head: '', branch: '', other: '' };
  const accounts = { placer: '', plain: '', viewer: '', headViewer: '', headPlain: '', branchPlacer: '', otherPlacer: '' };
  const orders: Record<string, string> = {};
  const lines: Record<string, string[]> = {};
  let channel = '';

  const port = () => h.container.resolve<OrderReadPort>('orderReadPort');

  /** The day `n` days before the cut-off, so the seeding order is the expected newest-first order. */
  const daysBefore = (n: number) => new Date(CUT_OFF.getTime() - n * 86_400_000);

  async function seedOrder(
    key: string,
    over: {
      organizationId?: string;
      placedBy?: string;
      paymentStatus?: PaymentStatus;
      status?: string;
      placedAt: Date;
      lines: Array<{ productId: string; variantId?: string; quantity: number }>;
    },
  ): Promise<void> {
    const em = h.em().fork();
    const address = { recipientName: 'T035', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' };
    const order = em.create(Order, {
      organizationId: over.organizationId ?? ids.org,
      placedByCustomerAccountId: over.placedBy ?? accounts.placer,
      salesChannelId: channel,
      status: over.status ?? 'completed',
      paymentStatus: over.paymentStatus ?? 'paid',
      deliveryAddress: address,
      billingAddress: address,
      deliveryMethodId: randomUUID(),
      deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 0 },
      paymentMethodId: randomUUID(),
      paymentMethodSnapshot: { code: 'pm', name: 'PM', kind: 'bank_transfer' },
      subtotal: '20.00',
      taxTotal: '0.00',
      deliveryTotal: '0.00',
      total: '20.00',
      currency: 'PLN',
      placedAt: over.placedAt,
    });
    await em.persist(order).flush();
    orders[key] = order.id;
    lines[key] = [];
    for (const line of over.lines) {
      const item = em.create(OrderItem, {
        orderId: order.id,
        productId: line.productId,
        productSnapshot: { sku: 'T035', name: 'T035 product', primaryAssetUrl: null },
        ...(line.variantId ? { variantId: line.variantId, variantSnapshot: { sku: 'T035-V', label: 'Red' } } : {}),
        quantity: line.quantity,
        unitPrice: '10.00',
        taxRate: '0.0000',
        lineTotal: '20.00',
      });
      await em.persist(item).flush();
      lines[key]!.push(item.id);
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    channel = await systemDefaultSalesChannelId(em);

    ids.org = (await makeRootOrg(em, 'T035 Flat')).id;
    ids.head = (await makeRootOrg(em, 'T035 Head')).id;
    ids.branch = (await makeRootOrg(em, 'T035 Branch')).id;
    ids.other = (await makeRootOrg(em, 'T035 Other')).id;
    const tree = new OrganizationTreeService(h.em);
    await em.transactional(async (tx) => {
      const node = await tx.findOneOrFail(Organization, { id: ids.branch });
      const parent = await tx.findOneOrFail(Organization, { id: ids.head });
      tree.assertNoCycle(node, parent);
      await tree.assertMaxDepth(tx, node, parent);
      await tree.applyReparentPaths(tx, node, parent);
    });

    accounts.placer = await makeAccount(em, ids.org);
    accounts.plain = await makeAccount(em, ids.org);
    accounts.viewer = await makeAccount(em, ids.org);
    accounts.headViewer = await makeAccount(em, ids.head, { rollup: true });
    accounts.headPlain = await makeAccount(em, ids.head, { rollup: true });
    accounts.branchPlacer = await makeAccount(em, ids.branch);
    accounts.otherPlacer = await makeAccount(em, ids.other);
    await seedMemberWithPermissions(em, {
      organizationId: ids.org,
      customerAccountId: accounts.viewer,
      permissions: ['orders.view_organization'],
    });
    await seedMemberWithPermissions(em, {
      organizationId: ids.head,
      customerAccountId: accounts.headViewer,
      permissions: ['orders.view_organization'],
    });

    // The placer's own orders, newest first by construction (fewer days before the cut-off).
    await seedOrder('twoLines', {
      placedAt: daysBefore(1),
      lines: [
        { productId: PRODUCT, quantity: 1 },
        { productId: OTHER_PRODUCT, quantity: 5 },
        { productId: PRODUCT, variantId: VARIANT, quantity: 4 },
      ],
    });
    await seedOrder('variant', { placedAt: daysBefore(2), lines: [{ productId: PRODUCT, variantId: VARIANT, quantity: 3 }] });
    await seedOrder('deferred', { paymentStatus: 'deferred', placedAt: daysBefore(3), lines: [{ productId: PRODUCT, quantity: 1 }] });
    await seedOrder('paid', { placedAt: daysBefore(4), lines: [{ productId: PRODUCT, quantity: 2 }] });
    // Excluded, one reason each.
    await seedOrder('cancelled', { status: 'cancelled', placedAt: daysBefore(1), lines: [{ productId: PRODUCT, quantity: 1 }] });
    await seedOrder('awaiting', { paymentStatus: 'awaiting_payment', placedAt: daysBefore(1), lines: [{ productId: PRODUCT, quantity: 1 }] });
    await seedOrder('failed', { paymentStatus: 'failed', placedAt: daysBefore(1), lines: [{ productId: PRODUCT, quantity: 1 }] });
    await seedOrder('refunded', { paymentStatus: 'refunded', placedAt: daysBefore(1), lines: [{ productId: PRODUCT, quantity: 1 }] });
    await seedOrder('otherProduct', { placedAt: daysBefore(1), lines: [{ productId: OTHER_PRODUCT, quantity: 1 }] });
    await seedOrder('afterCutOff', { placedAt: new Date(CUT_OFF.getTime() + 60_000), lines: [{ productId: PRODUCT, quantity: 1 }] });
    await seedOrder('atCutOff', { placedAt: CUT_OFF, lines: [{ productId: PRODUCT, quantity: 1 }] });
    // Other people's orders.
    await seedOrder('colleague', { placedBy: accounts.plain, placedAt: daysBefore(5), lines: [{ productId: PRODUCT, quantity: 1 }] });
    await seedOrder('branch', {
      organizationId: ids.branch,
      placedBy: accounts.branchPlacer,
      placedAt: daysBefore(6),
      lines: [{ productId: PRODUCT, quantity: 1 }],
    });
    await seedOrder('other', {
      organizationId: ids.other,
      placedBy: accounts.otherPlacer,
      placedAt: daysBefore(1),
      lines: [{ productId: PRODUCT, quantity: 1 }],
    });
  }, 90_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** The port, called under the customer's own tenant context (roll-up: their subtree). */
  async function purchasesOf(
    key: keyof typeof accounts,
    options: { limit?: number; placedAtOrBefore?: Date; includeRefunded?: boolean; orderId?: string } = {},
  ): Promise<Awaited<ReturnType<OrderReadPort['listPurchasesOfProductForCustomer']>>> {
    const organizationId = key.startsWith('head') ? ids.head : key.startsWith('branch') ? ids.branch : key.startsWith('other') ? ids.other : ids.org;
    const rollup = key === 'headViewer' || key === 'headPlain';
    const context = resolveTenantContext({
      kind: 'customer',
      customerAccountId: accounts[key],
      organizationId,
      ...(rollup ? { rollupSubtreeOrganizationIds: [ids.head, ids.branch] } : {}),
    });
    return runWithTenantContext(context, () =>
      port().listPurchasesOfProductForCustomer({ customerAccountId: accounts[key], organizationId }, PRODUCT, {
        placedAtOrBefore: options.placedAtOrBefore ?? CUT_OFF,
        limit: options.limit ?? 20,
        ...(options.includeRefunded ? { includeRefunded: true } : {}),
        ...(options.orderId ? { orderId: options.orderId } : {}),
      }),
    );
  }

  const keysOf = async (key: keyof typeof accounts, options?: { limit?: number; placedAtOrBefore?: Date; orderId?: string }) => {
    const byId = new Map(Object.entries(orders).map(([k, id]) => [id, k]));
    return (await purchasesOf(key, options)).map((p) => byId.get(p.orderId) ?? p.orderId);
  };

  it('answers the placer’s own paid and deferred orders of the product, newest first, the cut-off included', async () => {
    expect(await keysOf('placer')).toEqual(['atCutOff', 'twoLines', 'variant', 'deferred', 'paid']);
  });

  it('excludes a cancelled order, and awaiting_payment, failed and refunded, one case each', async () => {
    const keys = await keysOf('placer');
    for (const excluded of ['cancelled', 'awaiting', 'failed', 'refunded']) expect(keys).not.toContain(excluded);
  });

  it('answers an order refunded as a whole when asked to, marked, and still no other excluded one', async () => {
    const purchases = await purchasesOf('placer', { includeRefunded: true });
    expect(purchases.filter((p) => p.refunded).map((p) => p.orderId)).toEqual([orders['refunded']]);
    for (const key of ['cancelled', 'awaiting', 'failed']) expect(purchases.map((p) => p.orderId)).not.toContain(orders[key]);
    expect((await purchasesOf('placer')).some((p) => p.refunded)).toBe(false);
  });

  it('excludes an order placed after the cut-off, and one without a line of the product', async () => {
    const keys = await keysOf('placer');
    expect(keys).not.toContain('afterCutOff');
    expect(keys).not.toContain('otherProduct');
    expect(await keysOf('placer', { placedAtOrBefore: new Date(CUT_OFF.getTime() + 120_000) })).toContain('afterCutOff');
  });

  it('answers a variant line, and every line of the product with its id and quantity — never another product’s', async () => {
    const purchases = await purchasesOf('placer');
    const twoLines = purchases.find((p) => p.orderId === orders['twoLines']);
    expect(twoLines?.lines).toEqual([
      { orderItemId: lines['twoLines']![0], quantity: 1 },
      { orderItemId: lines['twoLines']![2], quantity: 4 },
    ]);
    expect(purchases.find((p) => p.orderId === orders['variant'])?.lines).toEqual([
      { orderItemId: lines['variant']![0], quantity: 3 },
    ]);
    expect(twoLines?.placedAt).toEqual(daysBefore(1));
  });

  it('answers a colleague’s order only with orders.view_organization', async () => {
    expect(await keysOf('plain')).toEqual(['colleague']);
    expect(await keysOf('viewer')).toEqual(['atCutOff', 'twoLines', 'variant', 'deferred', 'paid', 'colleague']);
  });

  it('never answers another Organization’s order', async () => {
    for (const key of ['placer', 'plain', 'viewer', 'headViewer'] as const) expect(await keysOf(key)).not.toContain('other');
    expect(await keysOf('otherPlacer')).toEqual(['other']);
  });

  it('answers the roll-up subtree’s order with orders.view_organization, and not without it', async () => {
    expect(await keysOf('headViewer')).toEqual(['branch']);
    expect(await keysOf('headPlain')).toEqual([]);
  });

  it('answers one named order by the same terms: readable, placed in time, good, whatever is newer', async () => {
    expect(await keysOf('placer', { limit: 1, orderId: orders['paid']! })).toEqual(['paid']);
    for (const key of ['cancelled', 'awaiting', 'failed', 'refunded', 'afterCutOff', 'otherProduct', 'colleague', 'other', 'branch']) {
      expect(orders[key], key).toBeDefined();
      expect(await keysOf('placer', { orderId: orders[key]! }), key).toEqual([]);
    }
    expect(await keysOf('viewer', { orderId: orders['colleague']! })).toEqual(['colleague']);
    expect(await keysOf('viewer', { orderId: orders['other']! })).toEqual([]);
  });

  it('honours the limit', async () => {
    expect(await keysOf('placer', { limit: 2 })).toEqual(['atCutOff', 'twoLines']);
    expect(await keysOf('placer', { limit: 1 })).toEqual(['atCutOff']);
  });

  it('refuses a limit outside 1–20', async () => {
    await expect(purchasesOf('placer', { limit: 0 })).rejects.toBeInstanceOf(RangeError);
    await expect(purchasesOf('placer', { limit: 21 })).rejects.toBeInstanceOf(RangeError);
  });

  it('under a system scope, keeps a holder of orders.view_organization to their own Organization', async () => {
    const answer = await withSystemScope('test: 215 T035 system-scope reach', () =>
      port().listPurchasesOfProductForCustomer({ customerAccountId: accounts.viewer, organizationId: ids.org }, PRODUCT, {
        placedAtOrBefore: CUT_OFF,
        limit: 20,
      }),
    );
    const found = new Set(answer.map((p) => p.orderId));
    expect(found.has(orders['colleague']!)).toBe(true);
    expect(found.has(orders['other']!)).toBe(false);
    expect(found.has(orders['branch']!)).toBe(false);
  });
});
