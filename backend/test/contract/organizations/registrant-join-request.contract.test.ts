import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, registrantJoinRequestResponseSchema } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { joinRequestFixtures } from './join-request-fixtures.js';

/**
 * `specs/191-membership-join-requests/` T041 (FR-051, FR-052, FR-092, FR-106;
 * `contracts/storefront-api.md` §2) — the registrant's own request:
 *
 * - `GET /api/v1/me/join-request` answers the caller's open request, then a
 *   decided one for 30 days, then `null`; nothing names the target;
 * - `POST /api/v1/me/join-request/:id/withdraw` withdraws the caller's own
 *   request as the registrant; another account's id is `404`, a stale version
 *   `409 ORGANIZATION_JOIN_REQUEST_DECIDED`.
 */
describe('the registrant’s join request (191 WP-5, T041)', () => {
  let h: BackendServerHandle;
  const f = joinRequestFixtures(() => h);
  const get = (cookie: string) => h.app.inject({ method: 'GET', url: '/api/v1/me/join-request', cookies: { b2b_session: cookie } });
  const withdraw = (cookie: string, id: string, expectedVersion: number) =>
    h.app.inject({ method: 'POST', url: `/api/v1/me/join-request/${id}/withdraw`, cookies: { b2b_session: cookie }, payload: { expectedVersion } });

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('answers null before any request, then the open request without naming the target', async () => {
    const { company } = await f.company();
    const registrant = await f.registrant();

    const none = await get(registrant.cookie);
    expect(none.statusCode, none.body).toBe(200);
    expect(none.json()).toEqual({ data: null });
    expect(none.headers['cache-control']).toBe('no-store');

    const request = await f.request(registrant.id, company.id, 'S191-OWN-NOTE');
    const open = await get(registrant.cookie);
    expect(open.statusCode, open.body).toBe(200);
    const view = registrantJoinRequestResponseSchema.parse(open.json()).data!;
    expect(view).toMatchObject({ id: request.id, state: 'pending', note: 'S191-OWN-NOTE', decidedAt: null, rejectionReason: null, version: 1 });
    expect(view.requestedTaxId).toBe(company.taxId);
    expect(Object.keys(open.json().data).sort()).toEqual(
      ['createdAt', 'decidedAt', 'expiresAt', 'id', 'note', 'rejectionReason', 'requestedName', 'requestedTaxId', 'state', 'version'].sort(),
    );
    for (const sentinel of [company.id, company.name]) expect(open.body).not.toContain(sentinel);
  });

  it('withdraws the caller’s own request as the registrant', async () => {
    const { company } = await f.company();
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, company.id);

    const res = await withdraw(registrant.cookie, request.id, request.version);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({ id: request.id, state: 'withdrawn', version: 2 });
    expect(res.body).not.toContain(company.id);

    const [row] = await f.sql<Array<{ state: string; decided_by_kind: string; decided_by_id: string }>>(
      `select "state", "decided_by_kind", "decided_by_id" from "organization_join_requests" where "id" = ?`,
      [request.id],
    );
    expect(row).toEqual({ state: 'withdrawn', decided_by_kind: 'registrant', decided_by_id: registrant.id });
    const entries = await h.em().fork().find(AuditLogEntry, { objectType: 'organization_join_request', objectId: request.id, action: 'organization.join_request.withdraw' });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorCustomerAccountId).toBe(registrant.id);

    // A withdrawn request is decided: shown for 30 days.
    expect((await get(registrant.cookie)).json().data).toMatchObject({ id: request.id, state: 'withdrawn' });
  });

  it('answers 409 for a stale version and 404 for another account’s request', async () => {
    const { company } = await f.company();
    const owner = await f.registrant();
    const stranger = await f.registrant();
    const request = await f.request(owner.id, company.id);

    const foreign = await withdraw(stranger.cookie, request.id, request.version);
    expect(foreign.statusCode, foreign.body).toBe(404);
    expect(foreign.json()).toMatchObject({ error: { code: ERROR_CODES.NOT_FOUND } });

    const stale = await withdraw(owner.cookie, request.id, request.version + 1);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json()).toMatchObject({ error: { code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_DECIDED } });

    const malformed = await withdraw(owner.cookie, 'not-a-uuid', 1);
    expect(malformed.statusCode).toBe(404);

    const [row] = await f.sql<Array<{ state: string }>>(`select "state" from "organization_join_requests" where "id" = ?`, [request.id]);
    expect(row!.state).toBe('pending');
  });

  it('answers another account’s request and an unknown id with byte-identical 404 bodies (Constitution XI)', async () => {
    const { company } = await f.company();
    const owner = await f.registrant();
    const stranger = await f.registrant();
    const request = await f.request(owner.id, company.id);

    const foreign = await withdraw(stranger.cookie, request.id, request.version);
    const unknown = await withdraw(stranger.cookie, randomUUID(), request.version);
    expect(foreign.statusCode, foreign.body).toBe(404);
    expect(unknown.statusCode, unknown.body).toBe(404);
    // Byte for byte, but for the per-request correlation id every envelope carries.
    const withoutRequestId = (body: string): string => body.replace(/"requestId":"[^"]*"/, '"requestId":"…"');
    expect(foreign.body).toMatch(/"requestId":"[^"]+"/);
    expect(withoutRequestId(foreign.body)).toBe(withoutRequestId(unknown.body));
    expect(foreign.headers['content-type']).toBe(unknown.headers['content-type']);
  });

  it('never reads or locks another account’s request under the widened scope', async () => {
    const { company } = await f.company();
    const owner = await f.registrant();
    const stranger = await f.registrant();
    const request = await f.request(owner.id, company.id);

    // Another transaction holds the owner's row `for update`. A lookup by
    // `{ id }` alone would wait on that lock; the stranger's lookup is held to
    // their own account in the `where` clause, so the row never qualifies and
    // the answer is `404` without waiting.
    const holder = h.em().fork();
    await holder.begin();
    try {
      await holder.execute(`select "id" from "organization_join_requests" where "id" = ? for update`, [request.id]);
      const timedOut = Symbol('timed out');
      const outcome = await Promise.race([
        withdraw(stranger.cookie, request.id, request.version),
        new Promise<typeof timedOut>((resolve) => setTimeout(() => resolve(timedOut), 3_000)),
      ]);
      expect(outcome, 'the stranger’s withdraw waited on the owner’s row lock').not.toBe(timedOut);
      expect((outcome as Awaited<ReturnType<typeof withdraw>>).statusCode).toBe(404);
    } finally {
      await holder.rollback().catch(() => undefined);
    }

    const [row] = await f.sql<Array<{ state: string; version: number }>>(
      `select "state", "version" from "organization_join_requests" where "id" = ?`,
      [request.id],
    );
    expect(row).toEqual({ state: 'pending', version: request.version });
  });

  it('stops showing a decided request after 30 days', async () => {
    const { company } = await f.company();
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, company.id);
    await withdraw(registrant.cookie, request.id, request.version);
    await f.sql(`update "organization_join_requests" set "decided_at" = now() - interval '31 days' where "id" = ?`, [request.id]);
    expect((await get(registrant.cookie)).json()).toEqual({ data: null });
  });

  it('refuses an anonymous caller', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/me/join-request' });
    expect(res.statusCode).toBe(401);
  });
});
