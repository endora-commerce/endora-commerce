import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OrderCommandPort } from '@endora-commerce/contracts';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedCrmOrder } from '../../helpers/seed-crm.js';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';

/**
 * Issue #470 (D-288, `specs/conventions/audit-state.md` §6) — an order's
 * external reference is an outside system's number and its hand-over message
 * is free text, and the platform-wide audit screen,
 * `GET /api/v1/admin/audit-log`, is read under `audit_log:read` without
 * Organization reach. So the entry `order.external_reference.set` leaves names
 * the system key, the state code and what changed, never the reference or the
 * message. The rows read are the ones this test's own writes produced, by the
 * order id the audit screen reports for them.
 */
const REFERENCE = 'S470-REFERENCE';
const REFERENCE_NEW = 'S470-REFERENCE-NEW';
const MESSAGE = 'S470-MESSAGE';
const SYSTEM = `erp_${randomUUID().slice(0, 8)}`;

interface Row {
  action: string;
  objectId: string;
  stateBefore: Record<string, unknown> | null;
  stateAfter: Record<string, unknown> | null;
}

describe('order external reference entries in the platform audit log (#470)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('carries the system key, the state code and the changed field names; no reference, message or Organization id', async () => {
    const orderId = (await seedCrmOrder(h.em())).id;
    const commands = h.container.resolve<OrderCommandPort>('orderCommandPort');
    const asAdmin = <T>(fn: () => Promise<T>) =>
      runWithTenantContext({ mode: 'all', actor: { kind: 'admin', id: TEST_ADMIN_ID } }, fn);

    await asAdmin(() => commands.setExternalReference(orderId, SYSTEM, { state: 'synced', reference: REFERENCE }));
    await asAdmin(() =>
      commands.setExternalReference(orderId, SYSTEM, { state: 'error', reference: REFERENCE_NEW, message: MESSAGE }),
    );

    const read = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/audit-log?filter[action]=order.external_reference.set&filter[objectId]=${orderId}`,
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(read.statusCode, read.body).toBe(200);
    const rows = (read.json() as { data: Row[] }).data.filter((row) => row.objectId === orderId);
    expect(rows).toHaveLength(2);

    expectNoAuditValues(rows, [REFERENCE, REFERENCE_NEW, MESSAGE, TEST_ORGANIZATION_ID]);
    const latest = rows.find((row) => row.stateAfter?.['state'] === 'error');
    expect(latest?.stateBefore).toEqual({ system: SYSTEM, state: 'synced' });
    expect(latest?.stateAfter).toEqual({ system: SYSTEM, state: 'error', changedFields: ['message', 'reference', 'state'] });
  });
});
