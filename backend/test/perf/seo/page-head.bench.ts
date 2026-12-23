// perf-weight: fast — about 60 s locally (boot and transform included): 150 categories, 50 override writes, 1 200 timed reads.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolvePageHead, storefrontPageDirectivesResponseSchema, type PageHeadDirectives } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/220-page-robots-canonical/` T055, SC-005 — what an active canonical override adds to a
 * head render: **at most 15 ms at p95** against the same render of a page with none.
 *
 * What a storefront head render adds for the directives is one read of
 * `GET /api/v1/storefront/seo/directives/:entityType/:entityId` (kept 300 s in the storefront's
 * Data Cache under the page's tag, and started beside the page's other reads) and one call of the
 * pure `resolvePageHead`. A cached render reads the Data Cache, whose cost does not depend on what
 * the answer holds, so the part an override can move is the backend's answer on a cache miss —
 * where an active override costs the target's evaluation (reachability, its own walked directives,
 * redirect sources, its address). This file times exactly that, in process (`app.inject`, no
 * network), over interleaved reads of:
 *
 * - **plain** categories with nothing stored (the read every page of a storefront with `seo` makes);
 * - **overridden** categories, each canonicalised by identity to another category, active.
 *
 * Reported: p50 and p95 of each, the p95 delta (the gate), and the resolver's own cost. The absolute
 * p95 of the overridden read is reported as well: it bounds what a cache miss adds to a render that
 * did not read the directives at all, network excluded.
 *
 * Run: `cd backend && PERF_RUN=true pnpm exec vitest run test/perf/seo/page-head.bench.ts`
 * (needs Postgres and Redis; read `specs/conventions/backend-test-suite.md` first). The rows commit;
 * the file deletes its own channel, categories and overrides afterwards.
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const PAGES = 50;
const ROUNDS = 12;
const WARMUP = 2;

function percentile(sorted: readonly number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
}

function summary(durations: number[]): { p50: number; p95: number } {
  const sorted = [...durations].sort((a, b) => a - b);
  return { p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95) };
}

describe.runIf(shouldRun)('220 T055 bench — what an active canonical override adds to a head', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const channel = { id: randomUUID(), code: `t220h-${stamp}` };
  const plain = Array.from({ length: PAGES }, () => randomUUID());
  const overridden = Array.from({ length: PAGES }, () => randomUUID());
  const targets = Array.from({ length: PAGES }, () => randomUUID());
  const all = [...plain, ...overridden, ...targets];

  const sql = (statement: string, params: unknown[] = []) => h.em().fork().getConnection().execute(statement, params);
  const read = (categoryId: string) =>
    h.app.inject({
      method: 'GET',
      url: `/api/v1/storefront/seo/directives/category/${categoryId}?language=en-US`,
      headers: { 'x-sales-channel': channel.code },
    });

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, prefix_default_language, created_at, updated_at)
       values (?, ?, '{"en-US":"220 bench"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, true, now(), now())`,
      [channel.id, channel.code],
    );
    await sql(
      `insert into categories (id, name, slug, sort_order, is_active, parent_category_id, custom_field_values, created_at, updated_at)
       select (r->>0)::uuid, jsonb_build_object('en-US', 'Category ' || (r->>1)), r->>1, 0, true, null, '{}'::jsonb, now(), now()
         from jsonb_array_elements(?::jsonb) r`,
      [JSON.stringify(all.map((id, i) => [id, `t220h-${stamp}-${i}`]))],
    );
    await h.salesChannels.cache.invalidateAll();
    for (const [i, id] of overridden.entries()) {
      const saved = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/seo/meta/category/${id}`,
        cookies: { b2b_session: 'stub-admin-session' },
        payload: { locale: 'en-US', canonical: `category:${targets[i]!}` },
      });
      expect(saved.statusCode, saved.body).toBe(200);
    }
  }, 300_000);

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from seo_meta_overrides where entity_id = any(array[?]::uuid[])`, [all]);
    await sql(`delete from categories where id = any(array[?]::uuid[])`, [all]);
    await sql(`delete from sales_channels where id = ?`, [channel.id]);
    await h.salesChannels.cache.invalidateAll();
    await teardownBackendServer(h);
  }, 300_000);

  it('adds no more than 15 ms at p95 (SC-005)', async () => {
    const timings = { plain: [] as number[], overridden: [] as number[] };
    const answers = { plain: [] as PageHeadDirectives[], overridden: [] as PageHeadDirectives[] };
    for (let round = 0; round < WARMUP + ROUNDS; round++) {
      for (let i = 0; i < PAGES; i++) {
        // Interleaved, and the order alternates per round, so neither kind always reads second.
        const order = (round + i) % 2 === 0 ? (['plain', 'overridden'] as const) : (['overridden', 'plain'] as const);
        for (const kind of order) {
          const id = kind === 'plain' ? plain[i]! : overridden[i]!;
          const started = performance.now();
          const res = await read(id);
          const elapsed = performance.now() - started;
          expect(res.statusCode, res.body).toBe(200);
          if (round < WARMUP) continue;
          timings[kind].push(elapsed);
          if (round === WARMUP) answers[kind].push(storefrontPageDirectivesResponseSchema.parse(res.json()).data);
        }
      }
    }
    // The fixture is what it says: every overridden page's override is active, no plain page has one.
    expect(answers.overridden.every((answer) => answer.canonicalPath !== null)).toBe(true);
    expect(answers.plain.every((answer) => answer.canonicalPath === null && answer.robots === null)).toBe(true);

    // The resolver's own cost, per call, over the answers just read.
    const own = { canonical: '/c/page', languages: { 'en-US': '/c/page', 'pl-PL': '/pl/c/strona', 'x-default': '/c/page' } };
    const resolver: number[] = [];
    for (let n = 0; n < 2_000; n++) {
      const directives = answers.overridden[n % answers.overridden.length]!;
      const started = performance.now();
      resolvePageHead({ own, directives });
      resolver.push(performance.now() - started);
    }

    const p = summary(timings.plain);
    const o = summary(timings.overridden);
    const r = summary(resolver);
    const delta = o.p95 + r.p95 - p.p95;
    process.stdout.write(
      `[page-head.bench] reads per kind=${timings.plain.length} ` +
        `plain p50=${p.p50.toFixed(2)} ms p95=${p.p95.toFixed(2)} ms; ` +
        `overridden p50=${o.p50.toFixed(2)} ms p95=${o.p95.toFixed(2)} ms; ` +
        `resolvePageHead p95=${(r.p95 * 1000).toFixed(1)} µs; ` +
        `p95 delta=${delta.toFixed(2)} ms\n`,
    );
    expect(delta).toBeLessThanOrEqual(15);
  }, 300_000);
});
