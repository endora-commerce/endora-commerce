/**
 * `specs/213-url-redirects/` T055 — the middleware's cost of a full redirect map, measured on the
 * standalone build (SC-001): 50 000 exact rules and 1 000 pattern and prefix rules ⇒ added p95
 * below 1 ms and below 40 MB of heap per channel.
 *
 * Not part of `pnpm --filter storefront run test` (it needs a production build and a running
 * backend). Run it from `storefront/` after `pnpm run build`:
 *
 *   node --experimental-strip-types --expose-gc test/perf/redirect-map.bench.ts
 *
 * How it measures:
 *  - A stand-in backend on an ephemeral port answers `GET /api/v1/storefront/url-redirects/map`
 *    with the map under test (ETag and `304` as the real route does) and passes every other request
 *    to the real backend (`BENCH_BACKEND`, default `http://127.0.0.1:3001`), so the channel,
 *    robots and reachability reads are the real ones.
 *  - Two standalone servers run side by side, `node .next/standalone/storefront/server.js` (Next
 *    refuses `next start` for `output: 'standalone'`): one whose map is empty, one whose map is
 *    full. Requests alternate between them, so the machine's noise lands on both alike. Each
 *    answers the same sequence of requests the middleware answers on its own — a
 *    trailing-slash address no rule matches, so the full map is searched (exact, every prefix,
 *    every pattern) and then Next's own `308` is sent. *Added p95* is the full map's p95 less the
 *    empty map's on that sequence. Hits (an exact rule, a pattern rule) are reported beside it, and
 *    so is the matcher alone, per call, on the same misses.
 *  - Heap per channel: each server's V8 heap after a full collection, read through its inspector;
 *    the full map's server less the empty map's is the budgeted figure. Beside it: the heap of the
 *    parsed map alone in this process (`JSON.parse` of the route's body), and the resident-memory
 *    growth, which moves with collection timing and is reported, not judged.
 *  - A process holds a second copy since issue #3041: the render runtime's, read for a page's
 *    `hreflang` alternates. The heap is read again after both servers rendered `BENCH_PAGE`, so
 *    the figure with both copies is measured too, and it is the one judged (T146).
 *
 * Knobs (env): BENCH_EXACT (50000), BENCH_PATTERN (500), BENCH_PREFIX (500), BENCH_REQUESTS
 * (2000), BENCH_CHANNEL (`pl_retail`), BENCH_BACKEND, BENCH_PORT (3040; the full map's server
 * listens on the next port), BENCH_PAGE (`/pl/blog`: a page that lists language alternates).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  buildRedirectMap,
  matchRedirect,
  type CompiledRedirectMap,
  type RedirectRuleDescriptor,
} from '@endora-commerce/contracts/url-redirect-matcher';

const EXACT = Number(process.env['BENCH_EXACT'] ?? '50000');
const PATTERN = Number(process.env['BENCH_PATTERN'] ?? '500');
const PREFIX = Number(process.env['BENCH_PREFIX'] ?? '500');
const REQUESTS = Number(process.env['BENCH_REQUESTS'] ?? '2000');
const CHANNEL = process.env['BENCH_CHANNEL'] ?? 'pl_retail';
const BACKEND = process.env['BENCH_BACKEND'] ?? 'http://127.0.0.1:3001';
const PORT = Number(process.env['BENCH_PORT'] ?? '3040');
const PAGE = process.env['BENCH_PAGE'] ?? '/pl/blog';
const MAP_PATH = '/api/v1/storefront/url-redirects/map';
const BUDGET_P95_MS = 1;
const BUDGET_HEAP_MB = 40;

function rulesOfSize(): RedirectRuleDescriptor[] {
  const rules: RedirectRuleDescriptor[] = [];
  const base = {
    scope: 'channel' as const,
    sourceQuery: [],
    languageCode: null,
    status: 301 as const,
    queryHandling: 'ignore' as const,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  for (let i = 0; i < EXACT; i++) {
    rules.push({
      ...base,
      id: `exact-${i}`,
      matchType: 'exact',
      sourcePath: `/old-catalogue/item-${i}`,
      keepRemainder: false,
      target: { kind: 'path', path: `/p/item-${i}` },
    });
  }
  for (let i = 0; i < PATTERN; i++) {
    rules.push({
      ...base,
      id: `pattern-${i}`,
      matchType: 'pattern',
      sourcePath: `/old-shop-${i}/*/*.html`,
      keepRemainder: false,
      target: { kind: 'path', path: `/c/shop-${i}/$1/$2` },
    });
  }
  for (let i = 0; i < PREFIX; i++) {
    rules.push({
      ...base,
      id: `prefix-${i}`,
      matchType: 'prefix',
      sourcePath: `/old-section-${i}`,
      keepRemainder: true,
      target: { kind: 'path', path: `/section-${i}` },
    });
  }
  return rules;
}

async function channelHeader(): Promise<CompiledRedirectMap> {
  const res = await fetch(`${BACKEND}${MAP_PATH}`, { headers: { 'x-sales-channel': CHANNEL } });
  if (!res.ok) throw new Error(`the backend's map for ${CHANNEL} answered ${res.status}; switch url_redirects on first`);
  return ((await res.json()) as { data: CompiledRedirectMap }).data;
}

/** A backend that serves `body` as the map and passes everything else to the real one. */
async function standInBackend(body: string, etag: string): Promise<{ url: string; close(): Promise<void> }> {
  const target = new URL(BACKEND);
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method === 'GET' && (req.url ?? '').split('?')[0] === MAP_PATH) {
      const headers = { etag, 'cache-control': 'no-cache', 'content-type': 'application/json; charset=utf-8' };
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers).end();
        return;
      }
      res.writeHead(200, headers).end(body);
      return;
    }
    const upstream = httpRequest(
      { host: target.hostname, port: target.port, method: req.method, path: req.url, headers: req.headers },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on('error', () => res.writeHead(502).end());
    req.pipe(upstream);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((done) => server.close(() => done())) };
}

async function startStorefront(backendUrl: string, port: number): Promise<ChildProcess> {
  const serverJs = resolve('.next/standalone/storefront/server.js');
  const child = spawn(process.execPath, [`--inspect=127.0.0.1:${port + 100}`, serverJs], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      HOSTNAME: '0.0.0.0',
      BACKEND_BASE_URL: backendUrl,
      NEXT_PUBLIC_SITE_URL: `http://127.0.0.1:${port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((done, fail) => {
    const timer = setTimeout(() => fail(new Error('the storefront did not start within 30 s')), 30_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('Ready')) {
        clearTimeout(timer);
        done();
      }
    });
    child.on('exit', (code) => fail(new Error(`the storefront exited with ${code}`)));
  });
  return child;
}

async function stop(child: ChildProcess): Promise<void> {
  child.removeAllListeners('exit');
  await new Promise<void>((done) => {
    child.once('exit', () => done());
    child.kill('SIGTERM');
  });
}

/**
 * The server's V8 heap in use after a full collection, read through its inspector
 * (`HeapProfiler.collectGarbage`, then `Runtime.getHeapUsage`). The middleware's sandbox shares
 * the process heap, so the difference between the two servers is the map's.
 */
async function heapAfterGcMb(port: number): Promise<number> {
  const targets = (await (await fetch(`http://127.0.0.1:${port + 100}/json/list`)).json()) as { webSocketDebuggerUrl: string }[];
  const socket = new WebSocket(targets[0]?.webSocketDebuggerUrl ?? '');
  await new Promise((done, fail) => {
    socket.addEventListener('open', done, { once: true });
    socket.addEventListener('error', fail, { once: true });
  });
  let next = 0;
  const call = (method: string) =>
    new Promise<Record<string, unknown>>((done) => {
      const id = ++next;
      const listener = (event: MessageEvent) => {
        const message = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown> };
        if (message.id !== id) return;
        socket.removeEventListener('message', listener);
        done(message.result ?? {});
      };
      socket.addEventListener('message', listener);
      socket.send(JSON.stringify({ id, method }));
    });
  try {
    await call('HeapProfiler.collectGarbage');
    await call('HeapProfiler.collectGarbage');
    const usage = await call('Runtime.getHeapUsage');
    return Number(usage['usedSize']) / 1024 / 1024;
  } finally {
    socket.close();
  }
}

function residentMb(pid: number | undefined): number {
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  const kb = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 'NaN');
  return kb / 1024;
}

async function timed(port: number, path: string, expectStatus: number): Promise<number> {
  const started = performance.now();
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { redirect: 'manual' });
  await res.arrayBuffer();
  const elapsed = performance.now() - started;
  if (res.status !== expectStatus) throw new Error(`${path} on :${port} answered ${res.status}, expected ${expectStatus}`);
  return elapsed;
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? Number.NaN;
}

interface Series {
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
}

function summary(samples: number[]): Series {
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return { p50: round(percentile(samples, 50)), p95: round(percentile(samples, 95)), p99: round(percentile(samples, 99)) };
}

const MISS = (i: number) => `/bench-miss/item-${i}/`;
const EXACT_HIT = (i: number) => `/old-catalogue/item-${(i * 7919) % EXACT}`;
const PATTERN_HIT = (i: number) => `/old-shop-${(i * 31) % PATTERN}/a${i}/b${i}.html`;

interface Running {
  readonly port: number;
  readonly child: ChildProcess;
  close(): Promise<void>;
}

async function serve(map: CompiledRedirectMap, port: number, label: string): Promise<Running> {
  const backend = await standInBackend(JSON.stringify({ data: map }), `"${map.channelId}.${map.revision}"`);
  const child = await startStorefront(backend.url, port);
  // The first request starts the map read; wait until a rule answers or, with no rule, the slash.
  const full = map.rules.id.length > 0;
  const deadline = Date.now() + 15_000;
  for (;;) {
    const res = await fetch(`http://127.0.0.1:${port}${full ? EXACT_HIT(1) : MISS(0)}`, { redirect: 'manual' });
    await res.arrayBuffer();
    if (res.status === (full ? 301 : 308)) break;
    if (Date.now() > deadline) throw new Error(`${label}: the map was not in force within 15 s`);
    await new Promise((done) => setTimeout(done, 100));
  }
  return {
    port,
    child,
    close: async () => {
      await stop(child);
      await backend.close();
    },
  };
}

/** The matcher alone, per call, on the request a miss sends it (the middleware's added work). */
function matcherCost(map: CompiledRedirectMap): Series {
  const samples: number[] = [];
  for (let i = 0; i < REQUESTS * 5; i++) {
    const started = performance.now();
    matchRedirect(map, { rawPath: `/bench-miss/item-${i}`, search: '', language: null });
    samples.push(performance.now() - started);
  }
  return summary(samples.slice(REQUESTS));
}

function parsedHeapMb(body: string): number {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (gc === undefined) return Number.NaN;
  gc();
  const before = process.memoryUsage().heapUsed;
  const held = JSON.parse(body) as unknown;
  gc();
  const after = process.memoryUsage().heapUsed;
  if (held === null) throw new Error('unreachable');
  return (after - before) / 1024 / 1024;
}

const header = await channelHeader();
const mapOf = (rules: readonly RedirectRuleDescriptor[], revision: number) =>
  buildRedirectMap(
    {
      channelId: header.channelId,
      revision,
      caseSensitive: header.caseSensitive,
      notFoundLog: header.notFoundLog,
      allowedHosts: header.allowedHosts,
      languages: header.languages,
    },
    rules,
  );
const full = mapOf(rulesOfSize(), 1_000_001);
const empty = mapOf([], 1_000_000);
const fullBody = JSON.stringify({ data: full });

const emptyServer = await serve(empty, PORT, 'empty map');
const fullServer = await serve(full, PORT + 1, 'full map');
try {
  // Warm both, then interleave the two so whatever else the machine does lands on both alike.
  for (let i = 0; i < 300; i++) {
    await timed(emptyServer.port, MISS(i), 308);
    await timed(fullServer.port, MISS(i), 308);
  }
  const emptyMiss: number[] = [];
  const fullMiss: number[] = [];
  const exactHit: number[] = [];
  const patternHit: number[] = [];
  for (let i = 0; i < REQUESTS; i++) {
    emptyMiss.push(await timed(emptyServer.port, MISS(i), 308));
    fullMiss.push(await timed(fullServer.port, MISS(i), 308));
    exactHit.push(await timed(fullServer.port, EXACT_HIT(i), 301));
    patternHit.push(await timed(fullServer.port, PATTERN_HIT(i), 301));
  }
  const emptyRss = residentMb(emptyServer.child.pid);
  const fullRss = residentMb(fullServer.child.pid);
  const emptyHeap = await heapAfterGcMb(emptyServer.port);
  const fullHeap = await heapAfterGcMb(fullServer.port);
  const middlewareHeapGrowth = fullHeap - emptyHeap;
  // A render waits 150 ms at most for the map, and the read goes on behind it: ask, wait, ask again.
  for (let i = 0; i < 3; i++) {
    for (const server of [emptyServer, fullServer]) await timed(server.port, PAGE, 200);
    await new Promise((done) => setTimeout(done, 2_000));
  }
  const serverHeapGrowth = (await heapAfterGcMb(fullServer.port)) - (await heapAfterGcMb(emptyServer.port));
  const emptySeries = summary(emptyMiss);
  const fullSeries = summary(fullMiss);
  const addedP95 = fullSeries.p95 - emptySeries.p95;
  const heapMb = parsedHeapMb(fullBody);
  const round = (n: number) => Math.round(n * 1000) / 1000;
  // eslint-disable-next-line no-console -- the bench's report is its output
  console.log(
    JSON.stringify(
      {
        corpus: { exact: EXACT, pattern: PATTERN, prefix: PREFIX, mapBytes: fullBody.length },
        requests: REQUESTS,
        emptyMap: { miss: emptySeries, heapAfterGcMb: round(emptyHeap), rssMb: round(emptyRss) },
        fullMap: {
          miss: fullSeries,
          exactHit: summary(exactHit),
          patternHit: summary(patternHit),
          heapAfterGcMb: round(fullHeap),
          rssMb: round(fullRss),
        },
        addedP95Ms: round(addedP95),
        matcherPerMissMs: matcherCost(full),
        middlewareHeapGrowthMb: round(middlewareHeapGrowth),
        serverHeapGrowthMb: round(serverHeapGrowth),
        parsedMapHeapMb: round(heapMb),
        residentGrowthMb: round(fullRss - emptyRss),
        budget: { addedP95Ms: BUDGET_P95_MS, heapMb: BUDGET_HEAP_MB },
        withinBudget: addedP95 < BUDGET_P95_MS && serverHeapGrowth < BUDGET_HEAP_MB,
      },
      null,
      2,
    ),
  );
} finally {
  await emptyServer.close();
  await fullServer.close();
}
