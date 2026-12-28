import { describe, expect, it } from 'vitest';
import { parseCsv, rowsToRecords, URL_REDIRECT_TEST_MAX_HOPS, URL_REDIRECT_TEST_REQUESTS_MAX, URL_REDIRECT_TEST_RUN_RETENTION_DAYS, type UrlRedirectTestResult } from '@endora-commerce/contracts';
import type { FollowInput, FollowResult } from '../services/tester-http.js';
import { TEST_RUN_STALE_AFTER_MS } from '../commands/test-run.commands.js';
import { MAINTENANCE_DAILY_TASKS, runTestRunExpiry, TEST_RUN_EXPIRY_BATCH, UrlRedirectMaintenanceService } from './maintenance.worker.js';
import {
  executeTestRun,
  HostRateLimiter,
  runLimitRefusal,
  TEST_RUN_CONCURRENCY,
  TESTER_HOST_INTERVAL_MS,
  testResultsCsv,
  type TestRunDeps,
  type TestRunStore,
} from './test-run.worker.js';

/**
 * `specs/213-url-redirects/` T103 (ruling OQ-5 limits; research R-9) — a live run in its worker:
 * manual redirects followed by the tester's requests (proved by `tester-live-guard.test.ts`),
 * four rows at a time, at most 50 000 requests per run, one request every 200 ms per host across
 * every run, cancel, a lazy-tier address reported `restricted_not_checked` without a request, the
 * rows and their CSV, and the 14-day expiry in the daily maintenance.
 */

const RUN = '21300000-0000-4000-8000-0000000103a1';
const OTHER_RUN = '21300000-0000-4000-8000-0000000103a2';
const CHANNEL = '21300000-0000-4000-8000-0000000103c1';
const OWN = 'https://staging.example.com';

function memoryStore(status: () => string = () => 'running') {
  const results = new Map<string, UrlRedirectTestResult[]>();
  const finished: Array<[string, string]> = [];
  let begun = 0;
  const store: TestRunStore = {
    async begin(runId) {
      begun += 1;
      return { id: runId, salesChannelId: CHANNEL, baseUrl: OWN, baseKind: 'own_origin', status: 'running' };
    },
    async status() {
      return status() as never;
    },
    async record(runId, rows) {
      results.set(runId, [...(results.get(runId) ?? []), ...rows]);
    },
    async finish(runId, outcome) {
      finished.push([runId, outcome]);
    },
  };
  return { store, results, finished, begun: () => begun };
}

type Handler = (input: FollowInput) => Promise<FollowResult> | FollowResult;

function completed(url: string, extra: Partial<FollowResult> = {}): FollowResult {
  return { firstStatus: 200, hops: 0, finalUrl: url, finalStatus: 200, chain: [{ url, status: 200 }], end: 'completed', errorCode: null, ...extra };
}

function deps(store: TestRunStore, handler: Handler, extra: Partial<TestRunDeps> = {}): TestRunDeps {
  return {
    store,
    http: { follow: async (input) => handler(input) },
    limiter: { acquire: async () => undefined },
    context: async () => ({ origins: { ownOrigin: OWN, allowedHosts: [] }, basicAuth: null, caseSensitive: false, restricted: new Set<number>() }),
    log: { error: () => undefined },
    ...extra,
  };
}

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ url: `/old-${i}` }));

describe('executeTestRun (213 T103)', () => {
  it('requests each address from the run origin, four at a time, and records every row in order', async () => {
    const { store, results, finished } = memoryStore();
    let inFlight = 0;
    let most = 0;
    const seen: string[] = [];
    await executeTestRun(
      deps(store, async (input) => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        seen.push(input.url.href);
        expect(input.maxHops).toBe(URL_REDIRECT_TEST_MAX_HOPS);
        expect(input.startOrigin).toBe(OWN);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return completed(input.url.href);
      }),
      { runId: RUN, rows: [...rows(19), { url: 'https://old-shop.example.com/kept/path?q=1#frag' }] },
    );
    expect(TEST_RUN_CONCURRENCY).toBe(4);
    expect(most).toBe(4);
    expect(seen).toContain(`${OWN}/kept/path?q=1`);
    const recorded = results.get(RUN)!;
    expect(recorded.map((r) => r.rowNumber)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(recorded[0]).toEqual({
      rowNumber: 1,
      inputUrl: '/old-0',
      expectedUrl: null,
      firstStatus: 200,
      hops: 0,
      finalUrl: `${OWN}/old-0`,
      finalStatus: 200,
      outcome: 'not_redirected',
      errorCode: null,
      chain: [{ url: `${OWN}/old-0`, status: 200 }],
    });
    expect(finished).toEqual([[RUN, 'completed']]);
  });

  it('keeps a path that starts with // or /\\ on the run origin, as a path (review of #2770)', async () => {
    const { store } = memoryStore();
    const seen: URL[] = [];
    await executeTestRun(
      deps(store, (input) => {
        seen.push(input.url);
        return completed(input.url.href);
      }, { concurrency: 1 }),
      { runId: RUN, rows: [{ url: '//other.example/x' }, { url: 'https://shop.example//other.example/x?q=1' }, { url: '/\\other.example/x' }] },
    );
    expect(seen.map((url) => url.origin)).toEqual([OWN, OWN, OWN]);
    expect(seen.map((url) => url.href)).toEqual([`${OWN}//other.example/x`, `${OWN}//other.example/x?q=1`, `${OWN}//other.example/x`]);
  });

  it('compares the final address with the expected target after normalisation', async () => {
    const { store, results } = memoryStore();
    await executeTestRun(
      deps(store, (input) => completed(`${OWN}/New/`, { firstStatus: 301, hops: 1, chain: [{ url: input.url.href, status: 301 }, { url: `${OWN}/New/`, status: 200 }] })),
      { runId: RUN, rows: [{ url: '/a', expected: '/new' }, { url: '/b', expected: `${OWN}/other` }] },
    );
    expect(results.get(RUN)!.map((r) => r.outcome)).toEqual(['pass', 'fail']);
  });

  it('passes no row whose final page is missing, and says when the page is removed (issue #3219)', async () => {
    const { store, results } = memoryStore();
    const status: Record<string, number> = { '/lost': 404, '/broken': 500, '/retired': 410, '/removed': 410 };
    await executeTestRun(
      deps(store, (input) => completed(`${OWN}/new`, { firstStatus: 301, hops: 1, finalStatus: status[input.url.pathname] ?? 200 })),
      { runId: RUN, rows: [{ url: '/lost', expected: '/new' }, { url: '/broken', expected: '/new' }, { url: '/retired', expected: '/new' }, { url: '/fine', expected: '/new' }, { url: '/removed' }] },
    );
    expect(results.get(RUN)!.map((r) => [r.outcome, r.finalStatus])).toEqual([['fail', 404], ['fail', 500], ['fail', 410], ['pass', 200], ['gone', 410]]);
  });

  it('records loops, long chains, hops off the allowed hosts and errors as their outcomes', async () => {
    const { store, results } = memoryStore();
    const ends: FollowResult['end'][] = ['loop', 'too_many_hops', 'left_allowed_hosts', 'error'];
    let i = 0;
    await executeTestRun(
      deps(store, (input) => {
        const end = ends[i++ % ends.length]!;
        return { ...completed(input.url.href), end, finalStatus: null, errorCode: end === 'error' ? 'timeout' : null };
      }, { concurrency: 1 }),
      { runId: RUN, rows: rows(4) },
    );
    expect(results.get(RUN)!.map((r) => [r.outcome, r.errorCode])).toEqual([
      ['loop', null],
      ['too_many_hops', null],
      ['left_allowed_hosts', null],
      ['error', 'timeout'],
    ]);
  });

  it('reports an address the lazy tier answers as restricted_not_checked, without a request', async () => {
    const { store, results } = memoryStore();
    const requested: string[] = [];
    await executeTestRun(
      deps(
        store,
        (input) => {
          requested.push(input.url.pathname);
          return completed(input.url.href);
        },
        { context: async () => ({ origins: { ownOrigin: OWN, allowedHosts: [] }, basicAuth: null, caseSensitive: false, restricted: new Set([1]) }) },
      ),
      { runId: RUN, rows: [{ url: '/public' }, { url: '/b2b-old' }] },
    );
    expect(requested).toEqual(['/public']);
    expect(results.get(RUN)!.map((r) => r.outcome)).toEqual(['not_redirected', 'restricted_not_checked']);
    expect(results.get(RUN)![1]).toMatchObject({ firstStatus: null, finalUrl: null, finalStatus: null, hops: 0, chain: [] });
  });

  it('requests nothing for a line that is no address, and says so (issues #3131, #3219)', async () => {
    const { store, results } = memoryStore();
    const requested: string[] = [];
    await executeTestRun(
      deps(store, (input) => {
        requested.push(input.url.pathname);
        return completed(input.url.href);
      }),
      { runId: RUN, rows: [{ url: 'zle adres' }, { url: '/public' }] },
    );
    expect(requested).toEqual(['/public']);
    expect(results.get(RUN)!.map((r) => [r.outcome, r.errorCode])).toEqual([
      ['not_an_address', 'not_an_address'],
      ['not_redirected', null],
    ]);
  });

  it('makes at most 50 000 requests per run; rows beyond end as error request_limit', async () => {
    expect(URL_REDIRECT_TEST_REQUESTS_MAX).toBe(50_000);
    const { store, results } = memoryStore();
    await executeTestRun(
      deps(
        store,
        async (input) => {
          // Two requests a row: the address and one hop.
          if (!(await input.takeRequest(input.url.hostname))) return { ...completed(input.url.href), end: 'error', errorCode: 'request_limit', finalStatus: null };
          if (!(await input.takeRequest(input.url.hostname))) return { ...completed(input.url.href), hops: 1, end: 'error', errorCode: 'request_limit', finalStatus: null };
          return completed(input.url.href, { hops: 1 });
        },
        { requestBudget: 5, concurrency: 1 },
      ),
      { runId: RUN, rows: rows(4) },
    );
    expect(results.get(RUN)!.map((r) => [r.outcome, r.errorCode])).toEqual([
      ['redirected', null],
      ['redirected', null],
      ['error', 'request_limit'],
      ['error', 'request_limit'],
    ]);
  });

  it('stops at a cancel: the rows not started are not requested and the run is not marked completed', async () => {
    let cancelled = false;
    const { store, results, finished } = memoryStore(() => (cancelled ? 'cancelled' : 'running'));
    let requests = 0;
    await executeTestRun(
      deps(
        store,
        (input) => {
          requests += 1;
          if (requests === 3) cancelled = true;
          return completed(input.url.href);
        },
        { concurrency: 1 },
      ),
      { runId: RUN, rows: rows(10) },
    );
    expect(requests).toBe(3);
    expect(results.get(RUN)).toHaveLength(3);
    expect(finished).toEqual([]);
  });

  it('does nothing for a run that was cancelled before it started', async () => {
    const { store, results, finished } = memoryStore();
    store.begin = async () => null;
    let requests = 0;
    await executeTestRun(deps(store, (input) => (requests++, completed(input.url.href))), { runId: RUN, rows: rows(3) });
    expect(requests).toBe(0);
    expect(results.size).toBe(0);
    expect(finished).toEqual([]);
  });

  it('marks the run failed when it cannot be carried out, and keeps what was recorded', async () => {
    const { store, finished } = memoryStore();
    await expect(
      executeTestRun(
        deps(store, () => completed('x'), {
          context: async () => {
            throw new Error('settings unreadable');
          },
        }),
        { runId: RUN, rows: rows(1) },
      ),
    ).rejects.toThrow('settings unreadable');
    expect(finished).toEqual([[RUN, 'failed']]);
  });
});

describe('one request every 200 ms per host, across runs (ruling OQ-5)', () => {
  it('is five requests a second', () => {
    expect(TESTER_HOST_INTERVAL_MS).toBe(200);
  });

  it('spaces two runs on one host through one shared schedule', async () => {
    const interval = 20;
    // The schedule as the Redis script keeps it: the next free slot per host.
    const next = new Map<string, number>();
    const slots: number[] = [];
    const limiter = new HostRateLimiter({
      reserve: async (host) => {
        const now = Date.now();
        const at = Math.max(now, next.get(host) ?? 0);
        next.set(host, at + interval);
        slots.push(at);
        return at - now;
      },
    });
    const times: number[] = [];
    const run = (runId: string) => {
      const { store } = memoryStore();
      return executeTestRun(
        deps(
          store,
          async (input) => {
            await input.takeRequest(input.url.hostname);
            times.push(Date.now());
            return completed(input.url.href);
          },
          { limiter },
        ),
        { runId, rows: rows(6) },
      );
    };
    await Promise.all([run(RUN), run(OTHER_RUN)]);
    expect(times).toHaveLength(12);
    // Every request booked its own slot on the one schedule, one interval apart...
    const booked = [...slots].sort((a, b) => a - b);
    expect(booked).toHaveLength(12);
    for (let i = 1; i < booked.length; i++) expect(booked[i]! - booked[i - 1]!).toBeGreaterThanOrEqual(interval);
    // ...and none went before its slot. Only the lower bound is asserted: a loaded event loop may
    // run a timer late, which narrows the gap between two requests without either going early.
    const sorted = [...times].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length; i++) expect(sorted[i]!).toBeGreaterThanOrEqual(booked[i]! - 2);
  });
});

describe('the live run limits at its start (ruling OQ-5)', () => {
  it('allows one running run per administrator and two per instance', () => {
    expect(runLimitRefusal({ addresses: 10, byAdministrator: 0, onInstance: 1 })).toBeNull();
    expect(runLimitRefusal({ addresses: 10, byAdministrator: 1, onInstance: 1 })).toEqual({ limit: 'per_administrator', max: 1 });
    expect(runLimitRefusal({ addresses: 10, byAdministrator: 0, onInstance: 2 })).toEqual({ limit: 'per_instance', max: 2 });
    expect(runLimitRefusal({ addresses: 10_001, byAdministrator: 0, onInstance: 0 })).toEqual({ limit: 'addresses', max: 10_000 });
  });
});

describe('testResultsCsv', () => {
  it('writes every cell through csvCell, remote values included', () => {
    const csv = testResultsCsv([
      {
        rowNumber: 1,
        inputUrl: '/old',
        expectedUrl: null,
        firstStatus: 301,
        hops: 1,
        finalUrl: '=HYPERLINK("x")',
        finalStatus: 200,
        outcome: 'fail',
        errorCode: null,
        chain: [
          { url: `${OWN}/old`, status: 301 },
          { url: '=HYPERLINK("x")', status: 200 },
        ],
      },
    ]);
    // One UTF-8 byte order mark, at the start (issue #3046); the first column keeps its name.
    expect(csv.lastIndexOf('\uFEFF')).toBe(0);
    expect(rowsToRecords(parseCsv(csv))[0]).toMatchObject({ row: '1', url: '/old' });
    const [header, line] = csv.trimEnd().split('\n');
    expect(header).toBe('\uFEFFrow,url,expected,first_status,hops,final_url,final_status,outcome,error,chain');
    expect(line).toContain(`"'=HYPERLINK(""x"")"`);
    expect(line).not.toMatch(/,=HYPERLINK/);
    expect(line).toContain(`${OWN}/old 301 > '=HYPERLINK`);
  });
});

describe('the daily expiry of live runs (213 T103, data-model.md §5)', () => {
  it('is one of the daily tasks, and deletes in batches of 500 until a batch is short', async () => {
    expect(URL_REDIRECT_TEST_RUN_RETENTION_DAYS).toBe(14);
    expect(MAINTENANCE_DAILY_TASKS).toContain('test_run_expiry');
    expect(TEST_RUN_EXPIRY_BATCH).toBe(500);
    const answers = [500, 500, 201];
    const asked: number[] = [];
    const deleted = await runTestRunExpiry({
      deleteExpired: async (limit) => {
        asked.push(limit);
        return answers.shift() ?? 0;
      },
    });
    expect(asked).toEqual([500, 500, 500]);
    expect(deleted).toBe(1_201);
  });
});

describe('the daily close of stale live runs (213 T103, review of #2770)', () => {
  it('runs before the expiry, and marks failed the runs queued or running for longer than 6 hours', async () => {
    expect(TEST_RUN_STALE_AFTER_MS).toBe(6 * 60 * 60 * 1000);
    expect(MAINTENANCE_DAILY_TASKS.indexOf('test_run_stale')).toBeGreaterThanOrEqual(0);
    expect(MAINTENANCE_DAILY_TASKS.indexOf('test_run_stale')).toBeLessThan(MAINTENANCE_DAILY_TASKS.indexOf('test_run_expiry'));
    const cutoffs: Date[] = [];
    const service = new UrlRedirectMaintenanceService({
      registry: { list: () => [] },
      trackedIds: async () => [],
      purge: async () => ({ entities: 0 }) as never,
      log: { error: () => undefined },
      failStaleTestRuns: async (cutoff) => {
        cutoffs.push(cutoff);
        return 2;
      },
    });
    const now = new Date('2026-12-20T12:00:00.000Z');
    expect(await service.failStaleTestRuns(now)).toBe(2);
    expect(cutoffs).toEqual([new Date('2026-12-20T06:00:00.000Z')]);
    await service.run();
    expect(cutoffs).toHaveLength(2);
  });
});
