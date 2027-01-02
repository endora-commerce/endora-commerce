import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectionPool } from '../../helpers/connection-pool.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * More buyers send a quote request at once than the database pool has
 * connections. A submission's transaction needs the one connection it holds:
 * when it read the parties, the number's prefix or the recipients on a second
 * one, every transaction waited for a connection another of them held, and
 * nothing in the process that needs the database was answered any more.
 */
describe('quote requests — more submissions at once than pooled connections', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 60_000);
  afterAll(() => teardownBackendServer(h));

  const post = (url: string, payload: Record<string, unknown>) =>
    h.app.inject({
      method: 'POST',
      url,
      cookies: { b2b_session: 'stub-customer-session' },
      headers: { 'content-type': 'application/json' },
      payload,
    });
  const submit = () => post('/api/v1/quote-requests', { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 5 }] });

  /** The answers' statuses, or how it failed to answer: a pool that waits for itself never does. */
  async function atOnce(request: () => ReturnType<typeof post>): Promise<number[] | string> {
    const count = (await connectionPool(h.em())).max + 5;
    return Promise.race([
      Promise.all(Array.from({ length: count }, request)).then((all) => [...new Set(all.map((one) => one.statusCode))]),
      new Promise<string>((resolve) => setTimeout(() => resolve('not answered within 20 s'), 20_000).unref()),
    ]);
  }

  it('answers every new request', async () => {
    expect(await atOnce(submit)).toEqual([201]);
  }, 30_000);

  it('answers every request submitted again', async () => {
    const first = await submit();
    expect(first.statusCode, first.body).toBe(201);
    const { id } = (first.json() as { data: { id: string } }).data;
    expect(await atOnce(() => post(`/api/v1/quote-requests/${id}/resubmit`, {}))).toEqual([201]);
  }, 30_000);

  it('answers every request submitted again that keeps its representative', async () => {
    const first = await submit();
    expect(first.statusCode, first.body).toBe(201);
    const { id } = (first.json() as { data: { id: string } }).data;
    const sql = (query: string, params: unknown[]) => h.em().getConnection().execute(query, params) as Promise<Array<{ n: string }>>;
    await sql(`update "quote_requests" set "assigned_admin_user_id" = ? where "id" = ?`, [TEST_ADMIN_ID, id]);
    // The Organization's own representatives would come first; the claim here is the connections.
    await sql(`delete from "organization_sales_rep_assignments" where "admin_user_id" <> ?`, [TEST_ADMIN_ID]);
    expect(await atOnce(() => post(`/api/v1/quote-requests/${id}/resubmit`, {}))).toEqual([201]);
    const [kept] = await sql(
      `select count(*) as "n" from "quote_requests" where "base_quote_request_id" = ? and "assigned_admin_user_id" = ?`,
      [id, TEST_ADMIN_ID],
    );
    expect(Number(kept!.n)).toBeGreaterThan(5);
  }, 30_000);
});
