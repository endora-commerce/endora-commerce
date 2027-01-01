// perf-weight: fast — one server, 200 quotes copied in one statement, three requests of 200 records; not yet timed on the CI runner.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ReassignmentResult } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { PLATFORM_ADMIN_ROLE_ID } from '../../helpers/seed-admins.js';
import { bindOrganizationToDefaultChannel } from '../../helpers/sales-channel-access.js';
import { withModulesDeactivated } from '../../helpers/modules-deactivated.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * `specs/228-bulk-owner-reassignment/` T025 (plan, *Performance Goals*) — a selection of 200 quotes,
 * the largest one request may carry, answers in under 10 s through the real route: each quote its
 * own Command, its own transaction and entry, then the two bell entries.
 *
 * The quotes are copies of one raised through the route, made in one statement, so the fixture costs
 * nothing next to what is measured. Each run moves all 200 to the other of two people, so every record
 * is a real move, never an `unchanged` that writes nothing.
 *
 * Tuning knobs (env):
 *   PERF_RUN                         — set to 'true' to run; otherwise skipped.
 *   PERF_ITERATIONS                  — requests measured (default 3)
 *   PERF_QUOTE_BULK_ASSIGN_MAX_MS    — budget of the slowest request (default 10 000)
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const iterations = Number(process.env['PERF_ITERATIONS'] ?? '3');
const budget = Number(process.env['PERF_QUOTE_BULK_ASSIGN_MAX_MS'] ?? '10000');
const SELECTION = 200;

describe.skipIf(!shouldRun)('quote_requests — bulk assignment of 200 quotes (T025)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const PLATFORM = { b2b_session: 'stub-admin-session' };
  const people: string[] = [];
  let ids: string[] = [];
  const sql = <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute<T[]>(statement, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    await withSystemScope('228 perf: two people', async () => {
      const em = h.orm.em.fork();
      const created = ['x', 'y'].map((label) =>
        em.create(AdminUser, {
          email: `228-perf-${label}-${stamp}@bulk.local`,
          passwordHash: 'x'.repeat(60),
          adminRoleId: PLATFORM_ADMIN_ROLE_ID,
          firstName: '228',
          lastName: label,
        } as Partial<AdminUser> as AdminUser),
      );
      await em.persist(created).flush();
      people.push(...created.map((person) => person.id));
    });
    await bindOrganizationToDefaultChannel(h, TEST_ORGANIZATION_ID);
    const raised = await withModulesDeactivated(['product_visibility_rules'], () =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/quote-requests',
        cookies: PLATFORM,
        payload: {
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
        },
      }),
    );
    expect(raised.statusCode, raised.body).toBe(201);
    const template = (raised.json() as { data: { id: string } }).data.id;
    const copies = await sql<{ id: string }>(
      `insert into "quote_requests"
         select (jsonb_populate_record(null::"quote_requests",
           to_jsonb(q) || jsonb_build_object('id', gen_random_uuid(), 'business_id', 'P228-' || n, 'assigned_admin_user_id', ?::uuid))).*
         from "quote_requests" q, generate_series(1, ?) n
         where q."id" = ?
       returning "id"`,
      [people[0], SELECTION, template],
    );
    ids = copies.map((row) => row.id);
    expect(ids).toHaveLength(SELECTION);
  }, 300_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it(`moves ${SELECTION} quotes in one request within ${budget} ms`, async () => {
    const samples: number[] = [];
    for (let run = 0; run < iterations; run += 1) {
      const from = people[run % 2]!;
      const to = people[(run + 1) % 2]!;
      const started = performance.now();
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/quote-requests/bulk/assign',
        cookies: PLATFORM,
        payload: { toAdminUserId: to, records: ids.map((id) => ({ id, expectedAdminUserId: from })) },
      });
      samples.push(performance.now() - started);
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: ReassignmentResult }).data.counts.moved).toBe(SELECTION);
    }
    // eslint-disable-next-line no-console -- the bench's report is its output
    console.info(`[perf] bulk assign of ${SELECTION} quotes: ${samples.map((ms) => Math.round(ms)).join(' / ')} ms`);
    expect(Math.max(...samples)).toBeLessThan(budget);
  }, 300_000);
});
