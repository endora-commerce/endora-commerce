import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORDER_LINE_ITEMS_MAX, type SubmitWithdrawalResult, type WithdrawalAvailability } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Organization } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { expectLineCountRefused } from '../../helpers/line-bounds.js';
import { resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { asMember, makeMember, makeOrganization, releaseMembers, type ReturnsFixtureMember } from './organization-fixtures.js';

/**
 * Issue #943 — a quote of up to 1,000 lines becomes one order, so a consumer withdraws from as many
 * lines of an order as it can hold (`ORDER_LINE_ITEMS_MAX`), not from 200 of them; one more is
 * `400 VALIDATION_FAILED` naming the lines.
 */
describe('943 — a withdrawal from every line of a large order', () => {
  let h: BackendServerHandle;
  let consumer: ReturnsFixtureMember;
  let orderId = '';
  let itemIds: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    const org = await makeOrganization(h.em().fork(), '943 Consumer');
    await withSystemScope('test: make the organization personal', async () => {
      const em = h.em().fork();
      const row = await em.findOneOrFail(Organization, { id: org });
      row.isPersonal = true;
      row.taxId = null;
      await em.flush();
    });
    consumer = await makeMember(h.em().fork(), org, 'member', { label: 'Consumer' });
    const seeded = await seedReturnableOrder(h.em().fork(), {
      organizationId: org,
      placedByCustomerAccountId: consumer.id,
      lines: Array.from({ length: ORDER_LINE_ITEMS_MAX + 1 }, () => ({ quantity: 2, returnableAtPurchase: true })),
    });
    orderId = seeded.orderId;
    itemIds = seeded.itemIds;
    await h.em().getConnection().execute(`update "orders" set "completed_at" = now() - interval '1 day' where "id" = ?`, [orderId]);
  }, 120_000);

  afterAll(async () => {
    releaseMembers();
    await teardownBackendServer(h);
  });

  const body = (count: number) => ({
    submissionId: randomUUID(),
    consumerName: 'Ewa Nowak',
    confirmationEmail: consumer.email,
    scope: 'lines',
    lines: itemIds.slice(0, count).map((orderItemId) => ({ orderItemId, quantity: 1 })),
    confirm: true,
  });

  it('offers every line of the order', async () => {
    const res = await asMember(h, consumer, 'GET', `/api/v1/orders/${orderId}/withdrawal`);
    expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
    const availability = (res.json() as { data: WithdrawalAvailability }).data;
    expect(availability.available).toBe(true);
    expect(availability.lines).toHaveLength(ORDER_LINE_ITEMS_MAX + 1);
  });

  it('refuses one line more than an order can hold, naming the lines', async () => {
    expectLineCountRefused(await asMember(h, consumer, 'POST', `/api/v1/orders/${orderId}/withdrawal`, body(ORDER_LINE_ITEMS_MAX + 1)), 'lines');
  });

  it(`withdraws from ${ORDER_LINE_ITEMS_MAX} lines in one statement and one case`, async () => {
    const res = await asMember(h, consumer, 'POST', `/api/v1/orders/${orderId}/withdrawal`, body(ORDER_LINE_ITEMS_MAX));
    expect(res.statusCode, res.body.slice(0, 500)).toBe(201);
    const { statement, returnCase } = (res.json() as { data: SubmitWithdrawalResult }).data;
    expect(statement.scope).toBe('lines');
    expect(statement.lines).toHaveLength(ORDER_LINE_ITEMS_MAX);
    const detail = await asMember(h, consumer, 'GET', `/api/v1/returns/${returnCase.id}`);
    expect(detail.statusCode, detail.body.slice(0, 500)).toBe(200);
    expect((detail.json() as { data: { items: unknown[] } }).data.items).toHaveLength(ORDER_LINE_ITEMS_MAX);
  }, 120_000);
});
