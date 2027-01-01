import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import {
  csvCell,
  csvDownload,
  isTestableAddress,
  neutraliseSpreadsheetCell,
  URL_REDIRECT_TEST_ADDRESSES_MAX,
  URL_REDIRECT_TEST_MAX_HOPS,
  URL_REDIRECT_TEST_NOT_AN_ADDRESS,
  URL_REDIRECT_TEST_REQUESTS_MAX,
  URL_REDIRECT_TEST_RESULTS_CSV_COLUMNS,
  type UrlRedirectTestResult,
  type UrlRedirectTestRow,
  type UrlRedirectTestRun,
} from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import type { FollowResult, TesterHttp, TesterOrigins } from '../services/tester-http.js';
import { sameAddress, splitAddress } from '../services/tester-simulate.js';

/**
 * `url_redirects.test_run` (`specs/213-url-redirects/` research R-9, T103, T105; Constitution X) —
 * a live tester run, carried out in a worker after `url_redirect.test_run.create` committed.
 *
 * - Each address is requested from the run's origin — its path and query only, whatever host the
 *   list names — and followed hop by hop by {@link TesterHttp}, which re-checks every hop.
 * - Four rows at a time; at most {@link URL_REDIRECT_TEST_REQUESTS_MAX} requests per run, rows
 *   beyond ending `error` with `request_limit`; one request every {@link TESTER_HOST_INTERVAL_MS}
 *   per host across every run of the deployment (a Redis schedule).
 * - A row the lazy tier answers is `restricted_not_checked` without a request: a live run sees
 *   what an anonymous visitor sees (research R-20).
 * - A cancel is seen before the next row starts; the rows already done are kept.
 *
 * The rows travel in the job: a run's list is not stored anywhere else, and its results are.
 */

export const URL_REDIRECTS_TEST_RUN_QUEUE = 'url_redirects.test_run';
export const TEST_RUN_JOB = 'run';
/** Rows requested at the same time within one run. */
export const TEST_RUN_CONCURRENCY = 4;
/** One request per host this often across every run: five a second (ruling OQ-5). */
export const TESTER_HOST_INTERVAL_MS = 200;
/** Rows written per statement. */
const RECORD_BATCH = 50;
const TEST_RUN_SCOPE_REASON = 'url_redirects: carry out a live tester run, platform-global';

export interface TestRunJobData {
  readonly runId: string;
  readonly rows: readonly UrlRedirectTestRow[];
}

/** A run as the worker reads it. */
export type TestRunRecord = Pick<UrlRedirectTestRun, 'id' | 'salesChannelId' | 'baseUrl' | 'baseKind' | 'status'>;

/** The run's rows and status, as the worker writes them. */
export interface TestRunStore {
  /** `queued` → `running`; `null` when the run is gone or no longer queued or running (cancelled). */
  begin(runId: string): Promise<TestRunRecord | null>;
  status(runId: string): Promise<UrlRedirectTestRun['status'] | null>;
  /** Writes rows and adds them to the run's counts. */
  record(runId: string, rows: readonly UrlRedirectTestResult[]): Promise<void>;
  /** `running` → `completed` or `failed`; a cancelled run stays cancelled. */
  finish(runId: string, status: 'completed' | 'failed'): Promise<void>;
}

/** The pace per host, shared by every run of the deployment. */
export interface HostLimiter {
  acquire(host: string): Promise<void>;
}

/** What one run needs beyond its rows. */
export interface TestRunContext {
  readonly origins: TesterOrigins;
  readonly basicAuth: string | null;
  readonly caseSensitive: boolean;
  /** Indexes of the rows the lazy tier answers. */
  readonly restricted: ReadonlySet<number>;
}

export interface TestRunDeps {
  readonly store: TestRunStore;
  readonly http: Pick<TesterHttp, 'follow'>;
  readonly limiter: HostLimiter;
  readonly context: (run: TestRunRecord, rows: readonly UrlRedirectTestRow[]) => Promise<TestRunContext>;
  readonly log: { error(obj: object, msg: string): void };
  readonly concurrency?: number;
  readonly requestBudget?: number;
}

/** The refusal a new run meets, or `null` (ruling OQ-5). */
export function runLimitRefusal(input: { addresses: number; byAdministrator: number; onInstance: number }): { limit: string; max: number } | null {
  if (input.addresses > URL_REDIRECT_TEST_ADDRESSES_MAX) return { limit: 'addresses', max: URL_REDIRECT_TEST_ADDRESSES_MAX };
  if (input.byAdministrator >= 1) return { limit: 'per_administrator', max: 1 };
  if (input.onInstance >= 2) return { limit: 'per_instance', max: 2 };
  return null;
}

function outcomeOf(follow: FollowResult, expected: string | undefined, caseSensitive: boolean): UrlRedirectTestResult['outcome'] {
  if (follow.end !== 'completed') return follow.end;
  if (expected === undefined) return follow.finalStatus === 410 ? 'gone' : follow.hops > 0 ? 'redirected' : 'not_redirected';
  // A missing or failing page is not the page the operator expects, whatever its address (issue #3219).
  if (follow.finalStatus !== null && follow.finalStatus >= 400) return 'fail';
  if (follow.finalUrl === null) return 'pass';
  return sameAddress(follow.finalUrl, expected, { caseSensitive }) ? 'pass' : 'fail';
}

/**
 * The address a row is requested at: the run's origin with the row's path and query. The path is
 * set on the origin rather than resolved against it, so a path starting with `//` or `/\` stays a
 * path on the run's origin instead of naming another host.
 */
export function addressOnRunOrigin(baseUrl: string, rowUrl: string): URL {
  const { path, search } = splitAddress(rowUrl);
  const url = new URL(baseUrl);
  url.pathname = path;
  url.search = search;
  return url;
}

/** Carries out one run; throws (after marking it `failed`) when it cannot be carried out at all. */
export async function executeTestRun(deps: TestRunDeps, job: TestRunJobData): Promise<void> {
  const run = await deps.store.begin(job.runId);
  if (run === null) return;
  try {
    const context = await deps.context(run, job.rows);
    const budget = deps.requestBudget ?? URL_REDIRECT_TEST_REQUESTS_MAX;
    let requests = 0;
    let next = 0;
    let stopped = false;
    const done: UrlRedirectTestResult[] = [];
    let written = 0;
    const flush = async (all: boolean): Promise<void> => {
      // Rows are written in row order: a row waits until every row before it is done.
      done.sort((a, b) => a.rowNumber - b.rowNumber);
      let ready = 0;
      while (ready < done.length && (done[ready] as UrlRedirectTestResult).rowNumber === written + ready + 1) ready += 1;
      if (ready === 0 || (!all && ready < RECORD_BATCH)) return;
      const batch = done.splice(0, ready);
      written += batch.length;
      await deps.store.record(run.id, batch);
    };
    const takeRequest = async (host: string): Promise<boolean> => {
      if (requests >= budget) return false;
      requests += 1;
      await deps.limiter.acquire(host);
      return true;
    };
    const lane = async (): Promise<void> => {
      for (;;) {
        if (stopped) return;
        const index = next;
        if (index >= job.rows.length) return;
        next += 1;
        if ((await deps.store.status(run.id)) !== 'running') {
          stopped = true;
          return;
        }
        const row = job.rows[index] as UrlRedirectTestRow;
        const base = {
          rowNumber: index + 1,
          inputUrl: row.url,
          expectedUrl: row.expected ?? null,
        };
        if (!isTestableAddress(row.url)) {
          done.push({ ...base, firstStatus: null, hops: 0, finalUrl: null, finalStatus: null, outcome: 'not_an_address', errorCode: URL_REDIRECT_TEST_NOT_AN_ADDRESS, chain: [] });
        } else if (context.restricted.has(index)) {
          done.push({ ...base, firstStatus: null, hops: 0, finalUrl: null, finalStatus: null, outcome: 'restricted_not_checked', errorCode: null, chain: [] });
        } else {
          const follow = await deps.http.follow({
            url: addressOnRunOrigin(run.baseUrl, row.url),
            origins: context.origins,
            startOrigin: run.baseUrl,
            basicAuth: context.basicAuth,
            maxHops: URL_REDIRECT_TEST_MAX_HOPS,
            takeRequest,
          });
          done.push({
            ...base,
            firstStatus: follow.firstStatus,
            hops: follow.hops,
            finalUrl: follow.finalUrl,
            finalStatus: follow.finalStatus,
            outcome: outcomeOf(follow, row.expected, context.caseSensitive),
            errorCode: follow.errorCode,
            chain: [...follow.chain],
          });
        }
        await flush(false);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, deps.concurrency ?? TEST_RUN_CONCURRENCY) }, () => lane()));
    await flush(true);
    // Rows left unwritten after a cancel are written as far as they are contiguous; the rest went with the cancel.
    if (!stopped) await deps.store.finish(run.id, 'completed');
  } catch (err) {
    deps.log.error({ err, runId: run.id }, 'url_redirects: a live tester run failed');
    await deps.store.finish(run.id, 'failed').catch(() => undefined);
    throw err;
  }
}

/**
 * The per-host pace: `reserve(host)` books the host's next free slot and answers how long to wait
 * for it, in milliseconds. In production it is {@link createRedisHostSchedule}, so every run of
 * every process shares one schedule per host.
 */
export class HostRateLimiter implements HostLimiter {
  constructor(
    private readonly deps: {
      readonly reserve: (host: string) => Promise<number>;
      readonly sleep?: (ms: number) => Promise<void>;
    },
  ) {}

  async acquire(host: string): Promise<void> {
    const wait = await this.deps.reserve(host.toLowerCase());
    if (wait > 0) await (this.deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(wait);
  }
}

/**
 * KEYS[1] the host's slot; ARGV[1] the interval in ms. Books the next free slot — now, or the
 * booked one when it is later — and answers the wait. Redis's clock, so processes need not agree.
 */
const RESERVE_SCRIPT = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local interval = tonumber(ARGV[1])
local booked = tonumber(redis.call('GET', KEYS[1]) or '0')
local at = math.max(now, booked)
redis.call('SET', KEYS[1], tostring(at + interval), 'PX', interval * 2 + 60000)
return at - now
`;

export function testerHostKey(host: string): string {
  return `url_redirects:tester:host:${host}`;
}

/** The shared schedule in Redis: one request per host every `intervalMs`. */
export function createRedisHostSchedule(
  redis: { eval(script: string, numberOfKeys: number, ...keysAndArguments: string[]): Promise<unknown> },
  intervalMs = TESTER_HOST_INTERVAL_MS,
): (host: string) => Promise<number> {
  return async (host) => Number(await redis.eval(RESERVE_SCRIPT, 1, testerHostKey(host), String(intervalMs)));
}

/** The results file of a run: every cell through `csvCell`; a chain is `url status > url status …`. */
export function testResultsCsv(rows: readonly UrlRedirectTestResult[]): string {
  const lines = [URL_REDIRECT_TEST_RESULTS_CSV_COLUMNS.join(',')];
  for (const row of rows) {
    const cells = [
      String(row.rowNumber),
      row.inputUrl,
      row.expectedUrl,
      row.firstStatus === null ? null : String(row.firstStatus),
      String(row.hops),
      row.finalUrl,
      row.finalStatus === null ? null : String(row.finalStatus),
      row.outcome,
      row.errorCode,
      // Each hop's address is a remote value, so each is neutralised, not only the first.
      row.chain.map((hop) => `${neutraliseSpreadsheetCell(hop.url)} ${hop.status}`).join(' > '),
    ];
    lines.push(cells.map((cell) => csvCell(cell)).join(','));
  }
  return csvDownload(`${lines.join('\n')}\n`);
}

/** The queue as the service uses it: BullMQ's `Queue`, or a test's stand-in. */
export interface TestRunQueue {
  add(name: string, data: TestRunJobData, options?: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

export function createTestRunQueue(connection: Redis): TestRunQueue {
  return new Queue<TestRunJobData>(URL_REDIRECTS_TEST_RUN_QUEUE, {
    connection,
    // A run is not retried: a second attempt would request every address again.
    defaultJobOptions: { removeOnComplete: true, removeOnFail: { count: 50 }, attempts: 1 },
  }) as unknown as TestRunQueue;
}

/** The consumer, where this process runs workers: two runs at a time, as the instance allows. */
export function startTestRunWorker(input: {
  readonly connection: Redis;
  readonly run: (job: TestRunJobData) => Promise<void>;
  readonly attach: (worker: Worker<TestRunJobData>) => void;
  readonly log: { error(obj: object, msg: string): void };
  /** BullMQ's key prefix; a test's own, so a shared Redis keeps runs apart. */
  readonly prefix?: string;
}): void {
  // A job runs with no caller: the scope is opened here, on the platform-global run it writes.
  const worker = new Worker<TestRunJobData>(URL_REDIRECTS_TEST_RUN_QUEUE, (job) => enterSystemScope(TEST_RUN_SCOPE_REASON, () => input.run(job.data)), {
    connection: input.connection,
    concurrency: 2,
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
  });
  worker.on('failed', (job, err) => {
    input.log.error({ err, runId: job?.data.runId }, 'url_redirects: a live tester run failed');
  });
  input.attach(worker);
}

