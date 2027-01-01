import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { computeDefaultTransitions } from '../../../../packages/modules/returns/src/backend/domain/return-status-graph.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';

/**
 * Issue #2474 — every `returns` write that recorded its audit-log entry by hand
 * is a Command (Constitution XIII). Over HTTP each leaves exactly one entry about
 * what it wrote, in the write's own transaction, with the actor the Command Bus
 * resolves from the request (`specs/conventions/audit-state.md` §7):
 *
 * - an administrator's write names the administrator and carries the request's
 *   IP address and user agent — the hand-written rows left both empty;
 * - a customer's write (cancelling their case, choosing a return delivery
 *   method) names the customer as `actorCustomerAccountId`, and leaves the
 *   impersonation column and both network columns empty. A customer's
 *   cancellation was recorded with the customer in `impersonatedCustomerAccountId`.
 *
 * The action names, the objects and the recorded state are unchanged. A
 * settlement records `return.settled` and the case entering `resolved`, once
 * each, as before. Entries are read only from the moment each case started.
 */
const USER_AGENT = 'returns-writes-command-test';

describe('returns writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  let startedAt: Date;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
  });

  beforeEach(() => {
    startedAt = new Date();
  });

  afterAll(async () => {
    await resetReturnGraph(h.em());
    await teardownBackendServer(h);
  });

  async function entries(objectType: string, objectId?: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(
      AuditLogEntry,
      { objectType, ...(objectId !== undefined ? { objectId } : {}), actedAt: { $gte: startedAt } },
      { orderBy: { actedAt: 'asc', id: 'asc' } },
    );
  }

  function admin(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: ADMIN_COOKIE,
      headers: { 'user-agent': USER_AGENT },
      ...(payload ? { payload } : {}),
    });
  }

  function customer(method: 'POST', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: CUSTOMER_COOKIE,
      headers: { 'user-agent': USER_AGENT },
      ...(payload ? { payload } : {}),
    });
  }

  async function fileCase(): Promise<{ caseId: string; itemId: string }> {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const reasonId = await anyReasonId(h.em());
    const res = await customer('POST', '/api/v1/returns', {
      orderId,
      kind: 'return',
      lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId }],
    });
    expect(res.statusCode, res.body).toBe(201);
    const data = (res.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    return { caseId: data.id, itemId: data.items[0]!.id };
  }

  function expectOperatorEntry(row: AuditLogEntry | undefined): void {
    expect(row?.actorAdminUserId ?? null).toBe(TEST_ADMIN_ID);
    expect(row?.impersonatedCustomerAccountId ?? null).toBeNull();
    expect(row?.ipAddress ?? null).not.toBeNull();
    expect(row?.userAgent ?? null).toBe(USER_AGENT);
  }

  function expectCustomerEntry(row: AuditLogEntry | undefined): void {
    expect(row?.actorAdminUserId ?? null).toBeNull();
    expect(row?.actorCustomerAccountId ?? null).toBe(TEST_CUSTOMER_ID);
    expect(row?.impersonatedCustomerAccountId ?? null).toBeNull();
    expect(row?.ipAddress ?? null).toBeNull();
    expect(row?.userAgent ?? null).toBeNull();
  }

  it('the workflow configuration — a status, the transition set, a reason and a method — records one operator entry per write', async () => {
    const code = `cmd_${randomUUID().slice(0, 8)}`;
    expect((await admin('POST', '/api/v1/admin/returns/statuses', { code, name: { en: 'Probe' }, defaultName: 'Probe' })).statusCode).toBe(201);
    expect((await admin('PATCH', `/api/v1/admin/returns/statuses/${code}`, { weight: 77 })).statusCode).toBe(200);
    expect((await admin('DELETE', `/api/v1/admin/returns/statuses/${code}`)).statusCode).toBe(200);
    const transitions = computeDefaultTransitions().map(({ fromStatusCode, toStatusCode }) => ({ fromStatusCode, toStatusCode }));
    expect((await admin('PUT', '/api/v1/admin/returns/transitions', { transitions })).statusCode).toBe(200);

    const statusRows = [...(await entries('return_status', code)), ...(await entries('return_status', 'graph'))];
    expect(statusRows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['return_status.create', null, { code, defaultName: 'Probe', notifyCustomerOnEntry: false }],
      [
        'return_status.update',
        { notifyCustomerOnEntry: false },
        { defaultName: 'Probe', weight: 77, color: '#64748b', isTerminal: false, notifyCustomerOnEntry: false },
      ],
      ['return_status.delete', { code, defaultName: 'Probe' }, null],
      ['return_status.replace_transitions', null, { count: transitions.length }],
    ]);
    for (const row of statusRows) expectOperatorEntry(row);

    const reason = await admin('POST', '/api/v1/admin/returns/reasons', { label: { en: 'Probe reason' }, appliesTo: 'return' });
    expect(reason.statusCode, reason.body).toBe(201);
    const reasonId = (reason.json() as { data: { id: string } }).data.id;
    expect((await admin('PATCH', `/api/v1/admin/returns/reasons/${reasonId}`, { isActive: false })).statusCode).toBe(200);
    expect((await admin('DELETE', `/api/v1/admin/returns/reasons/${reasonId}`)).statusCode).toBe(200);
    const reasonRows = await entries('return_reason', reasonId);
    expect(reasonRows.map((r) => r.action)).toEqual(['return_reason.create', 'return_reason.update', 'return_reason.delete']);
    for (const row of reasonRows) expectOperatorEntry(row);

    const method = await admin('POST', '/api/v1/admin/returns/delivery-methods', {
      deliveryMethodId: randomUUID(),
      returnCost: 9.99,
      currency: 'PLN',
    });
    expect(method.statusCode, method.body).toBe(201);
    const methodId = (method.json() as { data: { id: string } }).data.id;
    expect((await admin('PATCH', `/api/v1/admin/returns/delivery-methods/${methodId}`, { isActive: false })).statusCode).toBe(200);
    expect((await admin('DELETE', `/api/v1/admin/returns/delivery-methods/${methodId}`)).statusCode).toBe(200);
    const methodRows = await entries('return_delivery_method', methodId);
    expect(methodRows.map((r) => r.action)).toEqual([
      'return_delivery_method.create',
      'return_delivery_method.update',
      'return_delivery_method.delete',
    ]);
    for (const row of methodRows) expectOperatorEntry(row);
  });

  it('an operator transition records one `return.status_changed` entry naming the operator', async () => {
    const { caseId } = await fileCase();
    const moved = await admin('POST', `/api/v1/admin/returns/${caseId}/transition`, { to: 'authorized' });
    expect(moved.statusCode, moved.body).toBe(200);

    const rows = (await entries('return_case', caseId)).filter((r) => r.action === 'return.status_changed');
    expect(rows.map((r) => [r.stateBefore, r.stateAfter])).toEqual([[{ statusCode: 'new' }, { statusCode: 'authorized', hasReason: false }]]);
    expectOperatorEntry(rows[0]);
  });

  it('a customer cancelling their case is recorded as the customer, not as an impersonation', async () => {
    const { caseId } = await fileCase();
    const cancelled = await customer('POST', `/api/v1/returns/${caseId}/cancel`);
    expect(cancelled.statusCode, cancelled.body).toBe(200);

    const rows = (await entries('return_case', caseId)).filter((r) => r.action === 'return.status_changed');
    expect(rows.map((r) => [r.stateBefore, r.stateAfter])).toEqual([[{ statusCode: 'new' }, { statusCode: 'cancelled', hasReason: false }]]);
    expectCustomerEntry(rows[0]);
  });

  /** Passes on the hand-written row too: a regression guard for the customer's network columns. */
  it('a customer choosing a return delivery method is recorded as the customer, without network details', async () => {
    const { caseId } = await fileCase();
    expect((await admin('POST', `/api/v1/admin/returns/${caseId}/authorize`)).statusCode).toBe(200);
    const method = await admin('POST', '/api/v1/admin/returns/delivery-methods', {
      deliveryMethodId: randomUUID(),
      returnCost: 5,
      currency: 'PLN',
    });
    const methodId = (method.json() as { data: { id: string } }).data.id;
    const selected = await customer('POST', `/api/v1/returns/${caseId}/select-delivery-method`, { returnDeliveryMethodId: methodId });
    expect(selected.statusCode, selected.body).toBe(200);

    const rows = (await entries('return_case', caseId)).filter((r) => r.action === 'return_case.select_delivery_method');
    expect(rows).toHaveLength(1);
    expectCustomerEntry(rows[0]);
    await admin('DELETE', `/api/v1/admin/returns/delivery-methods/${methodId}`);
  });

  it('a shipment received and the case settled record each entry once, naming the operator', async () => {
    const { caseId, itemId } = await fileCase();
    expect((await admin('POST', `/api/v1/admin/returns/${caseId}/authorize`)).statusCode).toBe(200);
    const shipment = await admin('POST', `/api/v1/admin/returns/${caseId}/shipments`, { direction: 'inbound' });
    expect(shipment.statusCode, shipment.body).toBe(201);
    const shipmentId = (shipment.json() as { data: { id: string } }).data.id;
    const received = await admin('POST', `/api/v1/admin/returns/${caseId}/shipments/${shipmentId}/receive`);
    expect(received.statusCode, received.body).toBe(200);
    const settled = await admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, {
      resolutionType: 'repair',
      lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 0 }],
    });
    expect(settled.statusCode, settled.body).toBe(200);

    const shipmentRows = await entries('return_shipment', shipmentId);
    expect(shipmentRows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['return_shipment.create', null, { returnCaseId: caseId, direction: 'inbound' }],
      ['return_shipment.receive', { status: 'pending' }, { status: 'received' }],
    ]);
    for (const row of shipmentRows) expectOperatorEntry(row);

    const caseRows = (await entries('return_case', caseId)).filter((r) => r.action !== 'return_case.create');
    // The settlement's two entries share its transaction, so their order is not asserted.
    const described = caseRows.map((r) => `${r.action} ${(r.stateAfter as { statusCode?: string } | null)?.statusCode ?? '-'}`);
    expect(described.sort()).toEqual([
      'return.settled -',
      'return.status_changed authorized',
      'return.status_changed received',
      'return.status_changed resolved',
    ]);
    expect(caseRows.find((r) => r.action === 'return.settled')?.stateAfter).toMatchObject({
      resolutionType: 'repair',
      correctiveInvoice: 'not_requested',
    });
    for (const row of caseRows) expectOperatorEntry(row);
  });
});
