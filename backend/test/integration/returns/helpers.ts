import { randomUUID } from 'crypto';
import { expect } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import { DEFAULT_SALES_CHANNEL_TIME_ZONE, type SettlementPreview, type SettlementResult } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { BackendServerHandle } from '../../helpers/test-server.js';
import {
  DEFAULT_RETURN_STATUSES,
  computeDefaultTransitions,
} from '../../../../packages/modules/returns/src/backend/domain/return-status-graph.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { ReturnReason } from '../../helpers/package-entities.js';
import { Order, OrderItem, Refund, ReturnCaseItem } from '../../helpers/package-entities.js';

/** Today where the shop is: the day a statement of a refund is judged by. The day in UTC is still yesterday after midnight in Warsaw. */
export const shopToday = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_SALES_CHANNEL_TIME_ZONE }).format(new Date());

export const CUSTOMER_COOKIE = { b2b_session: 'stub-customer-session' };
export const ADMIN_COOKIE = { b2b_admin_session: 'stub-admin-session' };

/**
 * Restore the returns status graph to its seeded defaults. The status tables
 * are migration-seeded (not truncated between test files), and the US3 workflow
 * tests mutate them, so each returns test file resets the graph in `beforeAll`
 * to stay isolated regardless of file execution order.
 *
 * Only what differs from the defaults is touched: a status or transition the
 * defaults do not name is removed, and each default row is written back in
 * place (`on conflict … do update`), so the tables end as exactly the defaults
 * without emptying them first.
 */
export async function resetReturnGraph(em: EntityManager): Promise<void> {
  const statuses = DEFAULT_RETURN_STATUSES;
  const transitions = computeDefaultTransitions();
  const pairs = transitions.map(() => '("from_status_code" = ? and "to_status_code" = ?)').join(' or ');
  const pairParams = transitions.flatMap((t) => [t.fromStatusCode, t.toStatusCode]);
  await em.execute(`delete from "return_status_transitions" where not (${pairs})`, pairParams);
  await em.execute(
    `delete from "return_statuses" where "code" not in (${statuses.map(() => '?').join(', ')})`,
    statuses.map((s) => s.code),
  );
  const now = new Date();
  await em.execute(
    `insert into "return_statuses"
       ("id", "code", "name", "default_name", "is_initial", "is_terminal", "is_system", "weight", "color",
        "created_at", "updated_at")
     values ${statuses.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
     on conflict ("code") do update set
       "name" = excluded."name", "default_name" = excluded."default_name", "is_initial" = excluded."is_initial",
       "is_terminal" = excluded."is_terminal", "is_system" = excluded."is_system", "weight" = excluded."weight",
       "color" = excluded."color", "updated_at" = excluded."updated_at"`,
    statuses.flatMap((s) => [
      randomUUID(),
      s.code,
      JSON.stringify(s.name),
      s.defaultName,
      s.isInitial,
      s.isTerminal,
      s.isSystem,
      s.weight,
      s.color,
      now,
      now,
    ]),
  );
  await em.execute(
    `insert into "return_status_transitions" ("id", "from_status_code", "to_status_code", "is_system", "created_at")
     values ${transitions.map(() => '(?, ?, ?, ?, ?)').join(', ')}
     on conflict ("from_status_code", "to_status_code") do update set "is_system" = excluded."is_system"`,
    transitions.flatMap((t) => [randomUUID(), t.fromStatusCode, t.toStatusCode, t.isSystem, now]),
  );
}

export interface SeededOrder {
  orderId: string;
  itemIds: string[];
}

/** One seeded order line — feature 155 lets a test choose the quantity and the placement stamp. */
export interface SeededOrderLine {
  quantity: number;
  name?: string;
  productId?: string;
  /**
   * The line's `returnable_at_purchase` (feature 155, FR-016a). Omitted or
   * `null` = a line placed before the feature, which `returns` treats as
   * returnable (FR-025).
   */
  returnableAtPurchase?: boolean | null;
}

/**
 * Seed a completed order owned by the test customer with two lines
 * (quantities 3 and 1), or with `lines` when given. `status` defaults to
 * `completed` so the order is return-eligible; pass `new` to exercise the
 * not-eligible path.
 */
export async function seedReturnableOrder(
  em: EntityManager,
  opts: {
    status?: string;
    salesChannelId?: string;
    lines?: readonly SeededOrderLine[];
    /** `specs/170-organization-roles/` WP-14 — whose order it is; the test customer's by default. */
    organizationId?: string;
    placedByCustomerAccountId?: string;
    /** Issue #3757 — a refund of an order with no recorded payment asks what became of the money; paid by default. */
    paymentStatus?: Order['paymentStatus'];
    paymentMethodKind?: Order['paymentMethodSnapshot']['kind'];
  } = {},
): Promise<SeededOrder> {
  const order = em.create(Order, {
    organizationId: opts.organizationId ?? TEST_ORGANIZATION_ID,
    placedByCustomerAccountId: opts.placedByCustomerAccountId ?? TEST_CUSTOMER_ID,
    // Feature 078, D-95: `{channel}` renders the `sales_channels` row, so an
    // order has to be seeded on a channel that exists. This used to be
    // `randomUUID()` with a note telling every caller to pin one channel per
    // file, because two orders on two fresh channels both drew sequence 1 and
    // the second issuance died on `invoices_number_unique`. The pattern carries
    // the channel now, so the constraint that produced that note is gone.
    salesChannelId: opts.salesChannelId ?? (await systemDefaultSalesChannelId(em)),
    status: opts.status ?? 'completed',
    paymentStatus: opts.paymentStatus ?? 'paid',
    deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
    billingAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
    deliveryMethodId: randomUUID(),
    deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 0 },
    paymentMethodId: randomUUID(),
    paymentMethodSnapshot: { code: 'pm', name: 'PM', kind: opts.paymentMethodKind ?? 'bank_transfer' },
    subtotal: '300.00',
    taxTotal: '0.00',
    deliveryTotal: '0.00',
    total: '300.00',
    currency: 'PLN',
    placedAt: new Date(),
  });
  await em.persist(order).flush();

  if (opts.lines) {
    const items = opts.lines.map((line, i) =>
      em.create(OrderItem, {
        orderId: order.id,
        productId: line.productId ?? randomUUID(),
        productSnapshot: { sku: `SKU-${i + 1}`, name: line.name ?? `Line ${i + 1}`, primaryAssetUrl: null },
        quantity: line.quantity,
        unitPrice: '10.00',
        taxRate: '0.0000',
        lineTotal: (10 * line.quantity).toFixed(2),
        returnableAtPurchase: line.returnableAtPurchase ?? null,
      }),
    );
    await em.persist(items).flush();
    return { orderId: order.id, itemIds: items.map((it) => it.id) };
  }

  const item1 = em.create(OrderItem, {
    orderId: order.id,
    productId: randomUUID(),
    productSnapshot: { sku: 'SKU-1', name: 'Widget', primaryAssetUrl: null },
    quantity: 3,
    unitPrice: '100.00',
    taxRate: '0.0000',
    lineTotal: '300.00',
  });
  const item2 = em.create(OrderItem, {
    orderId: order.id,
    productId: randomUUID(),
    productSnapshot: { sku: 'SKU-2', name: 'Gadget', primaryAssetUrl: null },
    quantity: 1,
    unitPrice: '50.00',
    taxRate: '0.0000',
    lineTotal: '50.00',
  });
  await em.persist([item1, item2]).flush();

  return { orderId: order.id, itemIds: [item1.id, item2.id] };
}

/** Pick a seeded active reason id applicable to returns. */
export async function anyReasonId(em: EntityManager): Promise<string> {
  const reason = await em.findOneOrFail(ReturnReason, { isActive: true });
  return reason.id;
}

/** The `inject` of a test server, which is all {@link withDeductionReasons} needs. */
interface Injects {
  app: { inject(opts: { method: 'GET'; url: string; cookies: Record<string, string> }): Promise<{ statusCode: number; body: string; json(): unknown }> };
}

/**
 * Issue #2787 (PR 3) — a return line refunded below its default says what was
 * withheld and why: absent a kind it is a fee, and the reason is required.
 * Gives each such line of a settlement `reason`, judged as the settlement
 * judges it, against the default its prefill recomputes now; a line refunded
 * in full, a complaint's and one that moves no money are left as they are.
 */
export async function withDeductionReasons<L extends { returnCaseItemId: string; approvedRefundAmount: number }>(
  h: Injects,
  caseId: string,
  lines: readonly L[],
  reason = 'Opened packaging',
): Promise<Array<L & { deductionReason?: string }>> {
  const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${caseId}/settlement`, cookies: ADMIN_COOKIE });
  // A case that cannot be settled now has no prefill: its settlement is refused before any line is judged.
  if (res.statusCode !== 200) return [...lines];
  const items = (res.json() as {
    data: { items: Array<{ returnCaseItemId: string; defaultRefundAmount: number; allowedDeductionKinds?: string[] }> };
  }).data.items;
  const byId = new Map(items.map((it) => [it.returnCaseItemId, it]));
  return lines.map((line) => {
    const item = byId.get(line.returnCaseItemId);
    const reduced = item?.allowedDeductionKinds !== undefined && line.approvedRefundAmount < item.defaultRefundAmount;
    return reduced ? { ...line, deductionReason: reason } : line;
  });
}

/**
 * Issue #3859 — settles the case as `body` says, and holds the preview asked right before it to the
 * outcome: the same figures where it settled, the same refusal where the preview refused.
 */
export async function settleAsPreviewed(h: BackendServerHandle, caseId: string, body: object): Promise<LightMyRequestResponse> {
  const post = (path: string) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${caseId}/${path}`, cookies: ADMIN_COOKIE, payload: body });
  const [started] = await h
    .em()
    .getConnection()
    .execute<Array<{ started: boolean }>>('select settlement_decision is not null as started from return_cases where id = ?', [caseId]);
  const previewed = await post('settlement/preview');
  const settled = await post('settlement');
  if (previewed.statusCode !== 200) {
    const refusal = (res: LightMyRequestResponse) => [res.statusCode, (res.json() as { error: { code: string } }).error.code];
    expect(refusal(settled), settled.body).toEqual(refusal(previewed));
    return settled;
  }
  if (settled.statusCode !== 200) return settled;
  const preview = (previewed.json() as { data: SettlementPreview }).data;
  const result = (settled.json() as { data: SettlementResult }).data;
  const [refund, items] = await withSystemScope('test: what the settlement recorded', async () => {
    const em = h.em().fork();
    return [await em.findOne(Refund, { returnCaseId: caseId }), await em.find(ReturnCaseItem, { returnCaseId: caseId })] as const;
  });
  const sum = (amounts: ReadonlyArray<string | number | null | undefined>) => Number(amounts.reduce<number>((all, a) => all + Number(a ?? 0), 0).toFixed(2));
  expect(preview.missing).toEqual([]);
  expect(preview.total).toBe(result.totalRefundAmount);
  expect(preview.goods).toBe(sum(items.map((it) => it.approvedRefundAmount)));
  expect(preview.withheld).toBe(sum(items.map((it) => it.deductionAmount)));
  expect(sum([preview.goods, preview.delivery, preview.surcharge])).toBe(preview.total);
  if (refund) {
    expect(preview.debtLowered).toBe(Number(refund.creditDebtLowered ?? 0));
    expect(preview.amountDueLowered).toBe(Number(refund.amountDueLowered ?? 0));
    const rest = sum([refund.amount, -Number(refund.creditDebtLowered ?? 0), -Number(refund.amountDueLowered ?? 0)]);
    expect([preview.credited, preview.paidOut]).toEqual(refund.resolutionType === 'credit' ? [rest, 0] : [0, rest]);
    // Of a settlement that is only finished, the money may be out already, and nobody sends it.
    if (refund.resolutionType === 'refund' && !started?.started) expect(preview.paidOutBy === 'hand').toBe(refund.payoutDue);
  }
  return settled;
}

/** The erasure as the anonymisation triggers it: the owners of other data check that the account is anonymised (#3915). */
export async function eraseCustomer(h: BackendServerHandle, customerAccountId: string): Promise<number> {
  await h.em().getConnection().execute('update customer_accounts set deleted_at = now(), anonymized_at = now() where id = ?', [customerAccountId]);
  return (h.container.resolve('returnsErasureService') as { eraseForAccount(id: string): Promise<number> }).eraseForAccount(customerAccountId);
}
