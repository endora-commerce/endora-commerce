import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T103 (review of #2770) — a live run whose worker is gone stays
 * `queued` or `running` until it expires; the daily maintenance marks such a run `failed`, with
 * `finished_at` set, once it has been queued or running for longer than 6 hours. A newer run and a
 * finished one are left as they are.
 */

const CHANNEL = '21300000-0000-4000-8000-0000000103d1';

describe('url_redirects: the daily close of stale live runs (213 T103)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function insertRun(status: string, ageHours: number): Promise<string> {
    const id = randomUUID();
    await h.em().getConnection().execute(
      `insert into "url_redirect_test_runs" ("id", "sales_channel_id", "base_url", "base_kind", "status", "total", "passed", "failed", "errored", "created_by_admin_user_id", "created_at", "finished_at", "expires_at")
       values (?, ?, 'https://shop.example', 'own_origin', ?, 1, 0, 0, 0, ?, now() - make_interval(hours => ?), ?, now() + interval '14 days')`,
      [id, CHANNEL, status, randomUUID(), ageHours, status === 'completed' ? new Date(Date.now() - ageHours * 3_600_000 + 60_000) : null],
    );
    return id;
  }

  async function read(id: string): Promise<{ status: string; finished_at: Date | null }> {
    const rows = await h.em().getConnection().execute<Array<{ status: string; finished_at: Date | null }>>(
      `select "status", "finished_at" from "url_redirect_test_runs" where "id" = ?`,
      [id],
    );
    return rows[0]!;
  }

  it('marks failed the runs queued or running for longer than 6 hours, and leaves the others', async () => {
    const staleQueued = await insertRun('queued', 7);
    const staleRunning = await insertRun('running', 30);
    const freshRunning = await insertRun('running', 1);
    const oldCompleted = await insertRun('completed', 8);
    const before = await read(oldCompleted);

    const service = h.container.resolve<{ failStaleTestRuns(): Promise<number> }>('urlRedirectMaintenanceService');
    expect(await service.failStaleTestRuns()).toBeGreaterThanOrEqual(2);

    for (const id of [staleQueued, staleRunning]) {
      const run = await read(id);
      expect(run.status).toBe('failed');
      expect(run.finished_at).not.toBeNull();
    }
    expect(await read(freshRunning)).toEqual({ status: 'running', finished_at: null });
    expect(await read(oldCompleted)).toEqual(before);
  });
});
