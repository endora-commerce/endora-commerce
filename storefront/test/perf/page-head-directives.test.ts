// First: gives Next's stores the `AsyncLocalStorage` global they read when they load.
import 'next/dist/server/node-environment-baseline';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { workAsyncStorage, type WorkStore } from 'next/dist/server/app-render/work-async-storage.external';
import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external';
import { IncrementalCache } from 'next/dist/server/lib/incremental-cache';
import { nodeFs } from 'next/dist/server/lib/node-fs-methods';
import { createPatchedFetcher } from 'next/dist/server/lib/patch-fetch';

/**
 * `specs/220-page-robots-canonical/` T055, SC-005 — what an active canonical override adds to a head
 * render: **at most 15 ms at p95** against the same render of a page without one, cached.
 *
 * It times the category page's own `generateMetadata`, in this process, with every backend read
 * answered by Next's Data Cache: `fetch` is Next's patched one over a real `IncrementalCache` (the
 * file-system handler with its memory store, as `next start` uses), inside a work store. A stand-in
 * backend fills the cache once; a read that reaches it while the clock runs fails the test, so a
 * cache miss cannot pass for a cached render.
 *
 * The samples are paired: a page with an override and one without are rendered back to back, in an
 * order that alternates, and the gate is the p95 **of the paired differences**, not the difference
 * of two p95 values — which noise on the machine moves by itself.
 *
 * Not timed: `getServerContext`, which is replaced (its reads are the same for both kinds), and the
 * backend's work on a cache miss, which `backend/test/perf/seo/page-head.bench.ts` reports.
 *
 * Run: `cd storefront && PERF_RUN=true pnpm exec vitest run test/perf/page-head-directives.test.ts`
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const PAIRS = 50;
const ROUNDS = 40;
const WARMUP = 4;
const BUDGET_MS = 15;

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: { locale: 'pl-PL', salesChannelCode: 'web' },
    locale: 'pl-PL',
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
    // The channel's URL languages, which `withoutRedirectedAlternates` reads. None: the alternates
    // are left as the page wrote them, the same for both kinds of page, and no redirect map is read.
    urlState: { languages: [], aliases: [], current: 'pl-PL' },
  }),
}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));

const idOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Even: a plain page. Odd: a page whose canonical override is active. */
const PAGES = Array.from({ length: PAIRS * 2 }, (_, n) => ({ id: idOf(n), key: `category-${n}`, overridden: n % 2 === 1 }));

function answer(url: URL): unknown {
  const key = /\/categories\/resolve\/([^/?]+)/.exec(url.pathname)?.[1];
  if (key) {
    const page = PAGES.find((candidate) => candidate.key === key)!;
    return {
      kind: 'category',
      categoryId: page.id,
      key,
      globalKey: key,
      paths: {
        canonical: `/pl/c/${key}`,
        alternates: [
          { languageCode: 'en-US', path: `/c/${key}` },
          { languageCode: 'pl-PL', path: `/pl/c/${key}` },
        ],
        xDefault: `/c/${key}`,
      },
    };
  }
  if (url.pathname === '/api/v1/catalog/categories') {
    return PAGES.map((page) => ({ id: page.id, slug: page.key, urlKey: page.key, name: page.key, productCount: 1, sortOrder: 0, children: [] }));
  }
  const [, kind, entityId] = /\/seo\/(meta|directives)\/category\/([^/?]+)/.exec(url.pathname) ?? [];
  if (kind === 'meta') {
    return { entityType: 'category', entityId, language: 'pl-PL', title: null, description: null, ogTitle: null, ogDescription: null, ogImageUrl: null };
  }
  if (kind === 'directives') {
    const { overridden } = PAGES.find((candidate) => candidate.id === entityId)!;
    return {
      entityType: 'category',
      entityId,
      language: 'pl-PL',
      defaultLanguage: 'en-US',
      robots: null,
      canonicalPath: overridden ? '/pl/c/target' : null,
      excludedLanguages: overridden ? ['en-US', 'pl-PL'] : [],
    };
  }
  throw new Error(`unexpected read ${url.href}`);
}

const percentile = (values: readonly number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
};

describe.runIf(shouldRun)('220 T055 — what an active canonical override adds to a cached head', () => {
  let cacheDir: string;
  let backendReads = 0;
  let cache: IncrementalCache;
  let generateMetadata: (typeof import('../../app/(catalog)/c/[slug]/page'))['generateMetadata'];

  beforeAll(async () => {
    cacheDir = await mkdtemp(join(tmpdir(), 'page-head-cache-'));
    cache = new IncrementalCache({
      fs: nodeFs,
      dev: false,
      flushToDisk: false,
      serverDistDir: cacheDir,
      requestHeaders: {},
      maxMemoryCacheSize: 50 * 1024 * 1024,
      previewProps: { previewModeId: 'bench', previewModeSigningKey: '', previewModeEncryptionKey: '' },
      prerenderManifest: {
        version: 4,
        routes: {},
        dynamicRoutes: {},
        notFoundRoutes: [],
        preview: { previewModeId: 'bench', previewModeSigningKey: '', previewModeEncryptionKey: '' },
      },
    });
    const backend = async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
      backendReads += 1;
      return Response.json({ data: answer(new URL(input instanceof Request ? input.url : input)) });
    };
    vi.stubGlobal('fetch', createPatchedFetcher(backend, { workAsyncStorage, workUnitAsyncStorage }));
    ({ generateMetadata } = await import('../../app/(catalog)/c/[slug]/page'));
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await rm(cacheDir, { recursive: true, force: true });
  });

  /** One head render as one request: its own work store, over the shared Data Cache. */
  async function render(key: string) {
    const store = {
      isStaticGeneration: false,
      page: '/(catalog)/c/[slug]/page',
      route: '/c/[slug]',
      incrementalCache: cache,
      forceDynamic: true,
      previouslyRevalidatedTags: [],
      refreshTagsByCacheKind: new Map(),
      shouldTrackFetchMetrics: false,
      buildId: 'bench',
      cacheComponentsEnabled: false,
      dev: false,
    } as unknown as WorkStore;
    const started = performance.now();
    const head = await workAsyncStorage.run(store, () =>
      generateMetadata({ params: Promise.resolve({ slug: key }), searchParams: Promise.resolve({}) }),
    );
    const elapsed = performance.now() - started;
    await Promise.all(Object.values(store.pendingRevalidates ?? {}));
    return { head, elapsed };
  }

  it('adds no more than 15 ms at the p95 of the paired differences (SC-005)', async () => {
    // Fills the cache, and shows that the fixture is what it says.
    for (const page of PAGES) {
      const { head } = await render(page.key);
      expect(head.alternates?.canonical).toBe(page.overridden ? '/pl/c/target' : `/pl/c/${page.key}`);
    }
    expect(backendReads).toBeGreaterThan(PAGES.length);
    backendReads = 0;

    const plain: number[] = [];
    const overridden: number[] = [];
    const differences: number[] = [];
    for (let round = 0; round < WARMUP + ROUNDS; round++) {
      for (let pair = 0; pair < PAIRS; pair++) {
        const [plainKey, overriddenKey] = [PAGES[pair * 2]!.key, PAGES[pair * 2 + 1]!.key];
        let p: number;
        let o: number;
        if ((round + pair) % 2 === 0) {
          p = (await render(plainKey)).elapsed;
          o = (await render(overriddenKey)).elapsed;
        } else {
          o = (await render(overriddenKey)).elapsed;
          p = (await render(plainKey)).elapsed;
        }
        if (round < WARMUP) continue;
        plain.push(p);
        overridden.push(o);
        differences.push(o - p);
      }
    }
    expect(backendReads, 'a timed render read the backend: the cache was not warm').toBe(0);

    const added = percentile(differences, 0.95);
    process.stdout.write(
      `[page-head-directives] pairs=${differences.length} ` +
        `plain p50=${percentile(plain, 0.5).toFixed(3)} ms p95=${percentile(plain, 0.95).toFixed(3)} ms; ` +
        `overridden p50=${percentile(overridden, 0.5).toFixed(3)} ms p95=${percentile(overridden, 0.95).toFixed(3)} ms; ` +
        `paired difference p50=${percentile(differences, 0.5).toFixed(3)} ms p95=${added.toFixed(3)} ms\n`,
    );
    expect(added).toBeLessThanOrEqual(BUDGET_MS);
  }, 120_000);
});
