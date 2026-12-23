import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminOrderDetailSchema,
  ERROR_CODES,
  ORDER_EXTERNAL_REFERENCE_PORT,
  type OrderCommandPort,
  type OrderExternalReferencePort,
} from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { OTHER_TEST_ORGANIZATION_ID, TEST_ADMIN_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { CRM_ADMIN, seedCrmOrder } from '../../helpers/seed-crm.js';
import { OrderItem } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';

/**
 * Issue #1030 — `orderCommandPort.setExternalReference` and
 * `orderExternalReferencePort`'s reads, resolved from the composed container
 * the way a connector module resolves them: an external system's number for an
 * order, the hand-over's state and the other system's words,
 * recorded on the order with no admin HTTP call, audited per actual change
 * with the calling actor, and refused for an order the caller cannot see.
 *
 * `orders` declares `activation.nonDeactivatable`, so the port has no off
 * state to fail closed into; the gate `providePort` puts on it is the one
 * every port of this module carries, and is not re-proved here.
 */
const ACTION = 'order.external_reference.set';
const SYSTEM = `erp_${randomUUID().slice(0, 8)}`;

interface AuditRow {
  actorAdminUserId?: string | null;
  stateBefore?: Record<string, unknown> | null;
  stateAfter?: Record<string, unknown> | null;
}

describe('orders — orderExternalReferencePort (issue #1030)', () => {
  let h: BackendServerHandle;
  let orderId: string;
  let foreignOrderId: string;
  const port = () => h.container.resolve<OrderExternalReferencePort>(ORDER_EXTERNAL_REFERENCE_PORT);
  // The write is the aggregate port's; `orderExternalReferencePort.set` was removed in 0.114.0.
  const commands = () => h.container.resolve<OrderCommandPort>('orderCommandPort');
  const asAdmin = <T>(fn: () => Promise<T>) =>
    runWithTenantContext({ mode: 'all', actor: { kind: 'admin', id: TEST_ADMIN_ID } }, fn);
  const asSystem = <T>(fn: () => Promise<T>) => enterSystemScope('test: a connector records its reference', fn);
  const asOrganization = <T>(organizationId: string, fn: () => Promise<T>) =>
    runWithTenantContext({ mode: 'single-org', organizationId, actor: { kind: 'customer', id: randomUUID() } }, fn);
  const audit = async (objectId: string): Promise<AuditRow[]> =>
    (await h.auditLogService.query({ action: ACTION, objectId })) as unknown as AuditRow[];

  async function refusal(promise: Promise<unknown>): Promise<{ statusCode: number; code: string }> {
    try {
      await promise;
    } catch (error) {
      return error as { statusCode: number; code: string };
    }
    throw new Error('expected a refusal');
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    orderId = (await seedCrmOrder(h.em())).id;
    foreignOrderId = (await seedCrmOrder(h.em(), { organizationId: OTHER_TEST_ORGANIZATION_ID })).id;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('records a reference and its state, audited with the calling admin', async () => {
    const written = await asAdmin(() => commands().setExternalReference(orderId, SYSTEM, { state: 'synced', reference: 'ZS/2026/1042' }));
    expect(written).toMatchObject({ orderId, system: SYSTEM, reference: 'ZS/2026/1042', state: 'synced', message: null });

    const rows = await audit(orderId);
    expect(rows).toHaveLength(1);
    // The ORM hydrates a null column as `undefined`.
    expect(rows[0]!.stateBefore ?? null).toBeNull();
    expect(rows[0]).toMatchObject({
      actorAdminUserId: TEST_ADMIN_ID,
      // Issue #470 — the entry names what changed; the reference stays on the order.
      stateAfter: { system: SYSTEM, state: 'synced', changedFields: ['reference', 'state', 'system'] },
    });
    expect(Object.keys(rows[0]!.stateAfter ?? {}).sort()).toEqual(['changedFields', 'state', 'system']);
  });

  it('records nothing for a resend that changes nothing, and keeps `updatedAt`', async () => {
    const before = await asSystem(() => port().get(orderId, SYSTEM));
    const again = await asSystem(() => commands().setExternalReference(orderId, SYSTEM, { state: 'synced', reference: 'ZS/2026/1042' }));
    expect(again.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
    expect(await audit(orderId)).toHaveLength(1);
  });

  it('records a refusal as a second change, from a system actor', async () => {
    await asSystem(() =>
      commands().setExternalReference(orderId, SYSTEM, { state: 'error', message: 'Item 1042 is blocked for sale' }),
    );
    const rows = await audit(orderId);
    expect(rows).toHaveLength(2);
    const latest = rows.find((row) => row.stateAfter?.['state'] === 'error');
    expect(latest?.actorAdminUserId ?? null).toBeNull();
    expect(latest).toMatchObject({
      stateBefore: { system: SYSTEM, state: 'synced' },
      stateAfter: { system: SYSTEM, state: 'error', changedFields: ['message', 'state'] },
    });
    const recorded = JSON.stringify([latest?.stateBefore, latest?.stateAfter]);
    expect(recorded).not.toContain('ZS/2026/1042');
    expect(recorded).not.toContain('Item 1042 is blocked for sale');
  });

  it('reads the entry back, lists it, and finds the order by its reference', async () => {
    await asSystem(() => commands().setExternalReference(orderId, `${SYSTEM}_wms`, { state: 'pending' }));
    const listed = await asSystem(() => port().listForOrder(orderId));
    expect(listed.map((row) => row.system)).toEqual([SYSTEM, `${SYSTEM}_wms`]);
    expect(await asSystem(() => port().findOrderIds(SYSTEM, 'ZS/2026/1042'))).toEqual([orderId]);
    expect(await asSystem(() => port().findOrderIds(`${SYSTEM}_wms`, 'ZS/2026/1042'))).toEqual([]);
  });

  it('shows the entries on the admin order detail', async () => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${orderId}`, cookies: CRM_ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    const detail = adminOrderDetailSchema.parse((res.json() as { data: unknown }).data);
    expect(detail.externalReferences).toEqual([
      expect.objectContaining({ system: SYSTEM, reference: 'ZS/2026/1042', state: 'error', message: 'Item 1042 is blocked for sale' }),
      expect.objectContaining({ system: `${SYSTEM}_wms`, reference: null, state: 'pending', message: null }),
    ]);
  });

  it('refuses an unknown order with ORDER_NOT_FOUND and writes nothing', async () => {
    const unknown = randomUUID();
    expect(await refusal(asSystem(() => commands().setExternalReference(unknown, SYSTEM, { state: 'pending' })))).toMatchObject({
      statusCode: 404,
      code: ERROR_CODES.ORDER_NOT_FOUND,
    });
    expect(await audit(unknown)).toHaveLength(0);
  });

  it('refuses a malformed system key or message with VALIDATION_FAILED', async () => {
    for (const call of [
      () => commands().setExternalReference(orderId, 'ERP System', { state: 'pending' }),
      () => commands().setExternalReference(orderId, SYSTEM, { state: 'error', message: 'x'.repeat(1001) }),
    ]) {
      expect(await refusal(asSystem(call))).toMatchObject({ statusCode: 400, code: ERROR_CODES.VALIDATION_FAILED });
    }
  });

  it('confines reads and writes to the orders the caller can see', async () => {
    await asSystem(() => commands().setExternalReference(foreignOrderId, SYSTEM, { state: 'synced', reference: 'ZS/2026/9999' }));

    await asOrganization(TEST_ORGANIZATION_ID, async () => {
      expect(await refusal(commands().setExternalReference(foreignOrderId, SYSTEM, { state: 'pending' }))).toMatchObject({
        statusCode: 404,
        code: ERROR_CODES.ORDER_NOT_FOUND,
      });
      expect(await port().get(foreignOrderId, SYSTEM)).toBeNull();
      expect(await port().listForOrder(foreignOrderId)).toEqual([]);
      expect(await port().findOrderIds(SYSTEM, 'ZS/2026/9999')).toEqual([]);
    });
    expect(await asSystem(() => port().get(foreignOrderId, SYSTEM))).toMatchObject({ state: 'synced' });
  });

  /**
   * `specs/219-erp-stock-sync/` FR-016 — the set-based read `inventory` asks at
   * a stock synchronisation's completion: of these order lines, which belong to
   * an order the ERP had accepted (`synced`) by the time it read its stock?
   */
  describe('listItemsSyncedBy (spec 219, FR-016)', () => {
    const ERP = `erp_sync_${randomUUID().slice(0, 8)}`;

    async function orderWithLine(organizationId = TEST_ORGANIZATION_ID): Promise<{ orderId: string; itemId: string }> {
      const em = h.em().fork();
      const order = await seedCrmOrder(em, { organizationId });
      const item = em.create(OrderItem, {
        orderId: order.id,
        productId: SEED_PRODUCT_101_ID,
        productSnapshot: { sku: 'SEED-101', name: 'Seed 101', primaryAssetUrl: null },
        quantity: 2,
        unitPrice: '10.0000',
        taxRate: '0.2300',
        lineTotal: '20.00',
      });
      await em.persist(item).flush();
      return { orderId: order.id, itemId: item.id };
    }

    async function reference(orderId: string, state: 'pending' | 'synced' | 'error', updatedAt: Date, organizationId = TEST_ORGANIZATION_ID) {
      await h
        .em()
        .getConnection()
        .execute(
          `insert into "order_external_references" ("id", "organization_id", "order_id", "system", "state", "created_at", "updated_at")
           values (?, ?, ?, ?, ?, ?, ?)`,
          [randomUUID(), organizationId, orderId, ERP, state, updatedAt, updatedAt],
        );
    }

    it('answers the lines whose order the system reports synced at or before the instant, with product and variant', async () => {
      const snapshotAt = new Date('2026-12-01T10:00:00.000Z');
      const before = await orderWithLine();
      const exactly = await orderWithLine();
      const after = await orderWithLine();
      const pending = await orderWithLine();
      const unreferenced = await orderWithLine();
      await reference(before.orderId, 'synced', new Date('2026-12-01T09:00:00.000Z'));
      await reference(exactly.orderId, 'synced', snapshotAt);
      await reference(after.orderId, 'synced', new Date('2026-12-01T10:00:00.001Z'));
      await reference(pending.orderId, 'pending', new Date('2026-12-01T09:00:00.000Z'));

      const ids = [before, exactly, after, pending, unreferenced].map((o) => o.itemId);
      const answer = await asSystem(() => port().listItemsSyncedBy(ERP, [...ids, randomUUID(), 'not-a-uuid'], snapshotAt));

      expect(answer.sort((a, b) => a.orderItemId.localeCompare(b.orderItemId))).toEqual(
        [before, exactly]
          .map((o) => ({ orderItemId: o.itemId, orderId: o.orderId, productId: SEED_PRODUCT_101_ID, variantId: null }))
          .sort((a, b) => a.orderItemId.localeCompare(b.orderItemId)),
      );
      expect(await asSystem(() => port().listItemsSyncedBy(`${ERP}_other`, ids, snapshotAt))).toEqual([]);
      expect(await asSystem(() => port().listItemsSyncedBy('Not A Key', ids, snapshotAt))).toEqual([]);
      expect(await asSystem(() => port().listItemsSyncedBy(ERP, [], snapshotAt))).toEqual([]);
    });

    it('sees every organization from a system context, and only its own from an organization', async () => {
      const snapshotAt = new Date('2026-12-02T10:00:00.000Z');
      const mine = await orderWithLine();
      const foreign = await orderWithLine(OTHER_TEST_ORGANIZATION_ID);
      await reference(mine.orderId, 'synced', new Date('2026-12-02T09:00:00.000Z'));
      await reference(foreign.orderId, 'synced', new Date('2026-12-02T09:00:00.000Z'), OTHER_TEST_ORGANIZATION_ID);
      const ids = [mine.itemId, foreign.itemId];

      expect((await asSystem(() => port().listItemsSyncedBy(ERP, ids, snapshotAt))).map((r) => r.orderItemId).sort()).toEqual(
        [...ids].sort(),
      );
      await asOrganization(TEST_ORGANIZATION_ID, async () => {
        expect((await port().listItemsSyncedBy(ERP, ids, snapshotAt)).map((r) => r.orderItemId)).toEqual([mine.itemId]);
      });
    });
  });
});
