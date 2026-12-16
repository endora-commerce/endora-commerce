import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { QUOTE_REQUEST_AUDIT_KEYS } from '../../../../packages/modules/quote_requests/src/backend/services/quote-request-audit-state.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

/**
 * Issue #470 (D-288; `specs/conventions/audit-state.md` §6) — the platform-wide audit screen,
 * `GET /api/v1/admin/audit-log`, is read under `audit_log:read` without Organization reach. A
 * Quote Request is tenant-scoped, so the rows its writes leave there name what happened and never
 * carry the request's header note, line notes, descriptions, prices, share validity in days or
 * cancellation reason, nor its Organization or customer account. The rows read are this test's
 * own request's, by id. Every other Quote Request Command is held to the same rule in
 * `test/integration/quote_requests/audit-state-sentinels.test.ts`.
 */
describe('quote request entries in the platform audit log (#470)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('a quote created, revised and cancelled by the operator leaves names, never values, in GET /admin/audit-log', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        headerNote: 'S470-HEADER',
        expiresInDays: 347,
        items: [
          { productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 4704.47, lineNote: 'S470-LINE', lineDescription: 'S470-DESC' },
        ],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id, version } = (created.json() as { data: { id: string; version: number } }).data;

    const modified = await h.app.inject({
      method: 'PATCH',
      url: `${QR}/${id}`,
      cookies: ADMIN,
      headers: { 'if-match': `"${version}"` },
      payload: { headerNote: 'S470-HEADER-NEW', items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 4707.47, lineNote: 'S470-LINE-NEW' }] },
    });
    expect(modified.statusCode, modified.body).toBe(200);
    const cancelled = await h.app.inject({ method: 'POST', url: `${QR}/${id}/cancel`, cookies: ADMIN, payload: { reason: 'S470-REASON' } });
    expect(cancelled.statusCode, cancelled.body).toBe(200);

    const read = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/audit-log?filter[objectType]=quote_request&filter[objectId]=${id}`,
      cookies: ADMIN,
    });
    expect(read.statusCode, read.body).toBe(200);
    const rows = (read.json() as {
      data: Array<{ action: string; stateBefore: Record<string, unknown> | null; stateAfter: Record<string, unknown> | null }>;
    }).data;
    expect(rows.map((row) => row.action).sort()).toEqual(['quote_request.cancel', 'quote_request.create_on_behalf', 'quote_request.modify']);

    expectNoAuditValues(rows, ['S470', 4704.47, 4707.47, TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID]);
    const keys = new Set(rows.flatMap((row) => [...Object.keys(row.stateBefore ?? {}), ...Object.keys(row.stateAfter ?? {})]));
    expect([...keys].filter((key) => !QUOTE_REQUEST_AUDIT_KEYS.has(key))).toEqual([]);
    // §2 — the quote's own Organization and customer account are never a key of its entries.
    expect([...keys].filter((key) => key === 'organizationId' || key === 'customerAccountId')).toEqual([]);
    const create = rows.find((row) => row.action === 'quote_request.create_on_behalf')!.stateAfter!;
    // The share validity is named, never recorded as a number of days.
    expect(create).toMatchObject({ sharedWithCustomer: false, changedFields: ['shareValidityDays'] });
    expect(create).not.toHaveProperty('shareValidityDays');
    expect(Object.values(create)).not.toContain(347);
    expect(rows.find((row) => row.action === 'quote_request.cancel')?.stateAfter).toEqual({ status: 'Canceled', hasReason: true });
  });
});
