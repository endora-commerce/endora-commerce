import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectionPool } from '../../helpers/connection-pool.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/** A request that gets no pooled connection fails after a while, and the process goes on answering. */
describe('the wait for a pooled database connection', () => {
  let h: BackendServerHandle;
  beforeAll(async () => {
    h = await setupBackendServer();
  }, 60_000);
  afterAll(() => teardownBackendServer(h));

  it('ends after 20 seconds, and the connections are free again', async () => {
    const pool = (await h.em().getConnection().getNativeClient()) as unknown as {
      readonly options: { connectionTimeoutMillis: number };
    };
    expect(pool.options.connectionTimeoutMillis).toBe(20_000);
    const { max, used } = await connectionPool(h.em());

    pool.options.connectionTimeoutMillis = 1_000;
    try {
      // Every transaction holds a connection and reads on another, as many at once as fill the pool.
      let open = 0;
      const outcomes = await Promise.allSettled(
        Array.from({ length: max }, () =>
          h.em().fork().transactional(async (tx) => {
            await tx.execute('select 1');
            open += 1;
            while (open < max) await new Promise((resolve) => setTimeout(resolve, 5));
            await h.em().fork().execute('select 1');
          }),
        ),
      );
      const refused = outcomes.filter((one) => one.status === 'rejected');
      expect(refused.length).toBeGreaterThan(0);
      for (const one of refused) expect(String(one.reason)).toContain('timeout exceeded when trying to connect');
    } finally {
      pool.options.connectionTimeoutMillis = 20_000;
    }
    expect(used()).toBe(0);
    expect((await h.app.inject({ method: 'GET', url: '/api/v1/cart' })).statusCode).toBe(200);
  }, 30_000);
});
