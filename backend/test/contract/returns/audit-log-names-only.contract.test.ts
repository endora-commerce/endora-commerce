import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIE, resetReturnGraph } from '../../integration/returns/helpers.js';
import { allowOffPlatform, complaintReasonId, file, noOrderBody } from '../../integration/returns/off-platform-fixtures.js';
import { RETURN_CASE_AUDIT_KEYS } from '../../../../packages/modules/returns/src/backend/services/return-audit-state.js';

/**
 * Issue #470 (D-288; `specs/conventions/audit-state.md` §6) — the platform-wide audit
 * screen, `GET /api/v1/admin/audit-log`, is read under `audit_log:read` without
 * Organization reach. A return case is `@OrgScoped`, so the rows its writes leave there
 * name what happened and never carry the case's contact, address, lines, comment, the
 * reason a status changed or the settlement note, nor its Organization or customer
 * account. The rows read are this test's own case's, by id. Every other audited
 * `returns` write is held to the same rule in
 * `test/integration/returns/audit-state-sentinels.test.ts`.
 */
describe('return case entries in the platform audit log (#470)', () => {
  let h: BackendServerHandle;
  let undo: () => Promise<void>;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    undo = await allowOffPlatform(h);
  });

  afterAll(async () => {
    await undo();
    await teardownBackendServer(h);
  });

  it('a filed, authorized and settled case leaves names, never values, in GET /admin/audit-log', async () => {
    const reasonId = await complaintReasonId(h.em());
    const filed = await file(
      h,
      noOrderBody(reasonId, {
        lines: [{ modelName: 'S470-MODEL', quantity: 1, reasonId, description: 'S470-DESCRIPTION', serialNumber: 'S470-SERIAL' }],
        purchase: { proofNumber: 'S470-PROOF', date: '2026-10-01' },
        contact: { name: 'S470-NAME', email: 's470@example.test', phone: '+48 470 470 470' },
        returnAddress: { name: 'S470-NAME', street: 'S470-STREET', postalCode: '47-047', city: 'S470-CITY', countryCode: 'PL' },
        comment: 'S470-COMMENT',
      }),
      { headers: { 'x-sales-channel': 'default' } },
    );
    expect(filed.statusCode, filed.body).toBe(201);
    const id = (filed.json() as { data: { id: string } }).data.id;

    const moved = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${id}/transition`,
      cookies: ADMIN_COOKIE,
      payload: { to: 'authorized', reason: 'S470-REASON' },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    const settled = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${id}/settlement`,
      cookies: ADMIN_COOKIE,
      payload: { lines: [], resolutionType: 'settled_outside', resolutionNote: 'S470-NOTE' },
    });
    expect(settled.statusCode, settled.body).toBe(200);

    const read = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/audit-log?filter[objectType]=return_case&filter[objectId]=${id}`,
      cookies: ADMIN_COOKIE,
    });
    expect(read.statusCode, read.body).toBe(200);
    const rows = (read.json() as {
      data: Array<{ action: string; stateBefore: Record<string, unknown> | null; stateAfter: Record<string, unknown> | null }>;
    }).data;
    expect(rows.map((row) => row.action).sort()).toEqual([
      'return.settled',
      'return.status_changed',
      'return.status_changed',
      'return_case.create',
    ]);

    expectNoAuditValues(rows, [
      'S470',
      's470@example.test',
      '470 470 470',
      '47-047',
      TEST_ORGANIZATION_ID,
      TEST_CUSTOMER_ID,
    ]);
    const keys = new Set(rows.flatMap((row) => [...Object.keys(row.stateBefore ?? {}), ...Object.keys(row.stateAfter ?? {})]));
    expect([...keys].filter((key) => !RETURN_CASE_AUDIT_KEYS.has(key))).toEqual([]);
    expect(rows.find((row) => row.action === 'return_case.create')?.stateAfter).toMatchObject({ offPlatform: true, lineCount: 1 });
    expect(rows.map((row) => row.stateAfter)).toContainEqual({ statusCode: 'authorized', hasReason: true });
    expect(rows.find((row) => row.action === 'return.settled')?.stateAfter).toMatchObject({ resolutionType: 'settled_outside', hasNote: true });
  });
});
