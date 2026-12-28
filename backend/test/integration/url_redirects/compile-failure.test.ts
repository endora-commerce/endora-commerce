import { randomUUID } from 'node:crypto';
import { Queue, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { URL_REDIRECTS_COMPILE_QUEUE } from '../../../../packages/modules/url_redirects/dist/backend/services/compile-service.js';
import { startCompileWorker } from '../../../../packages/modules/url_redirects/dist/backend/workers/compile.worker.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T150 — on a real queue, with the channel state the server keeps: only a
 * failure no retry follows is kept, with the time of the first; a channel that fails every time holds
 * up no other and logs its whole error once; the first compile that succeeds clears it.
 */
describe('url_redirects compile failures (213 T150)', () => {
  let h: BackendServerHandle;
  let connections: Redis[];
  let queue: Queue;
  let worker: Worker;
  let prefix: string;
  const tag = randomUUID().slice(0, 8);
  const failing = randomUUID();
  const other = randomUUID();
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const service = () =>
    h.container.resolve<{ compile(channelId: string): Promise<unknown>; recordFailure(channelId: string, at: Date): Promise<Date> }>('urlRedirectCompileService');
  /** `undefined` without a state row, `null` once a compile succeeded. */
  const failedSince = async (channelId: string): Promise<Date | null | undefined> => {
    const rows = (await sql(`select failed_since from url_redirect_channel_states where sales_channel_id = ?`, [channelId])) as Array<{ failed_since: string | null }>;
    const since = rows[0]?.failed_since;
    return since == null ? since : new Date(since);
  };

  const connect = (): Redis => {
    const c = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    connections.push(c);
    return c;
  };
  const start = (run: (channelId: string) => Promise<unknown>, failed = (channelId: string, at: Date) => service().recordFailure(channelId, at)) => {
    const log = { warn: vi.fn(), error: vi.fn() };
    startCompileWorker({ connection: connect(), prefix, attach: (w) => void (worker = w as unknown as Worker), log, run, failed });
    return log;
  };
  const ask = (channelId: string, attempts = 2) =>
    queue.add('compile', { channelId }, { attempts, backoff: { type: 'fixed', delay: 10 }, removeOnComplete: true, removeOnFail: true });
  const broken = async (): Promise<never> => Promise.reject(new Error('no address source'));

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const [id, code] of [[failing, `urf-a-${tag}`], [other, `urf-b-${tag}`]]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"213 failure"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [id, code],
      );
    }
  });
  afterAll(async () => {
    if (!h) return;
    for (const id of [failing, other]) {
      await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [id]);
      await sql(`delete from sales_channels where id = ?`, [id]);
    }
    await teardownBackendServer(h);
  });
  beforeEach(async () => {
    connections = [];
    prefix = `ur-compile-failure-${randomUUID().slice(0, 8)}`;
    queue = new Queue(URL_REDIRECTS_COMPILE_QUEUE, { connection: connect(), prefix });
    await sql(`delete from url_redirect_channel_states where sales_channel_id in (?, ?)`, [failing, other]);
  });
  afterEach(async () => {
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
    for (const c of connections) c.disconnect();
  });

  it('keeps the first failure after the last attempt, logs its whole error once, and is cleared by a compile that succeeds', async () => {
    let works = false;
    const run = vi.fn((channelId: string) => (works ? service().compile(channelId) : broken()));
    const log = start(run);
    await ask(failing);
    await vi.waitFor(() => expect(log.error).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(run).toHaveBeenCalledTimes(2);
    expect(log.error.mock.calls[0]![0]).toMatchObject({ err: expect.any(Error), channelId: failing });
    const since = await failedSince(failing);
    expect(since).toBeInstanceOf(Date);

    // The periodic pass asks again, and it fails again: the time stays, and the log gets one line.
    await ask(failing);
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ since: since!.toISOString() }), expect.stringContaining('still fails')), { timeout: 10_000 });
    expect(await failedSince(failing)).toEqual(since);
    expect(log.error).toHaveBeenCalledTimes(1);
    for (const [entry] of log.warn.mock.calls) expect(entry).not.toHaveProperty('err');

    works = true;
    await ask(failing);
    await vi.waitFor(async () => expect(await failedSince(failing)).toBeNull(), { timeout: 10_000 });
  });

  it('compiles the other channels while one fails every time', async () => {
    start((channelId) => (channelId === failing ? broken() : service().compile(channelId)));
    await ask(failing, 5);
    await ask(other);
    await vi.waitFor(async () => {
      expect(await failedSince(other)).toBeNull();
      expect(await failedSince(failing)).toBeInstanceOf(Date);
    }, { timeout: 10_000 });
  });

  it('keeps nothing when a retry succeeds', async () => {
    let calls = 0;
    const failed = vi.fn(async (_channelId: string, at: Date) => at);
    start(async (channelId) => ((calls += 1) === 1 ? broken() : service().compile(channelId)), failed);
    await ask(other);
    await vi.waitFor(async () => expect(await failedSince(other)).toBeNull(), { timeout: 10_000 });
    expect(calls).toBe(2);
    expect(failed).not.toHaveBeenCalled();
  });

  it('logs the error of a failure it could not keep', async () => {
    const log = start(broken, async () => Promise.reject(new Error('no database')));
    await ask(failing, 1);
    await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), expect.stringContaining('could not be recorded')), { timeout: 10_000 });
  });
});
