import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { returnCaseOrderLockKey } from '@endora-commerce/contracts';
import { ReturnCaseItem } from '../../helpers/package-entities.js';
import { CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * Issue #417, review of PR #423 — case creation is serialised per order. The
 * quantity check and the cumulative default refunds both read the order's
 * earlier cases; two cases created at once on one order both read none, so
 * both could return the last unit and both refund it. The second must wait for
 * the first and see it.
 */
describe('returns — concurrent cases on one order', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('lets one of two simultaneous cases return the last unit, and refuses the other', async () => {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const reasonId = await anyReasonId(h.em());
    // The second seeded line has a quantity of 1.
    const create = () =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/returns',
        cookies: CUSTOMER_COOKIE,
        payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[1], quantity: 1, reasonId }] },
      });
    const results = await Promise.all([create(), create(), create()]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 422, 422]);
    const items = await withSystemScope('test: count the cases', () =>
      h.em().fork().find(ReturnCaseItem, { orderItemId: itemIds[1]! }),
    );
    expect(items, 'one case holds the last unit').toHaveLength(1);
  });

  it('waits for a case of the same order whose id is spelled in the other letter case', async () => {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    expect(orderId.toUpperCase(), 'the id has a letter in it').not.toBe(orderId);
    const reasonId = await anyReasonId(h.em());
    const create = (id: string) =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/returns',
        cookies: CUSTOMER_COOKIE,
        payload: { orderId: id, kind: 'return', lines: [{ orderItemId: itemIds[1], quantity: 1, reasonId }] },
      });

    // Another write about the order holds its lock, as a settlement does while it moves money.
    const other = h.em().fork();
    await other.begin();
    let settled = false;
    const [stored, spelled] = await (async () => {
      try {
        await other.execute('select pg_advisory_xact_lock(hashtext(?))', [returnCaseOrderLockKey(orderId)]);
        const both = [create(orderId), create(orderId.toUpperCase())];
        const done = both.map((request) => request.then(() => { settled = true; }));
        const waiting = async (): Promise<number> => {
          const rows = await h.em().getConnection().execute<Array<{ n: number }>>(
            `select count(*)::int as n from pg_locks
              where locktype = 'advisory' and not granted
                and database = (select oid from pg_database where datname = current_database())`,
          );
          return rows[0]!.n;
        };
        const deadline = Date.now() + 15_000;
        while (!settled && (await waiting()) < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
        expect(settled, 'neither request passed the lock').toBe(false);
        expect(await waiting(), 'both requests wait for it').toBe(2);
        await other.commit();
        await Promise.all(done);
        return await Promise.all(both);
      } catch (error) {
        if (other.isInTransaction()) await other.rollback();
        throw error;
      }
    })();

    expect([stored!.statusCode, spelled!.statusCode].sort(), `${stored!.body} | ${spelled!.body}`).toEqual([201, 422]);
    const items = await withSystemScope('test: count the cases', () =>
      h.em().fork().find(ReturnCaseItem, { orderItemId: itemIds[1]! }),
    );
    expect(items, 'one case holds the last unit').toHaveLength(1);
  });
});
