// perf-weight: heavy — not yet measured on the CI runner; 92 s on a dev box (seeding 5 000 products and two 50 000-row imports, 2026-12-19); see the T082 note in specs/213-url-redirects/tasks.md.
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T082 (SC-003) — a URL redirects file of 50 000 rows through the
 * import/export centre, end to end (`POST /api/v1/admin/import/url-redirects`: the CSV parsed, every
 * cell read back, every row validated as a save is, the graph check over the file and the stored
 * rules): the dry run within 60 s, and the apply — one `url_redirect.import` Command — within 60 s.
 * The apply also reports how long it held `url_redirects:rules`, which every other writer waits
 * for (T082 ruling): sampled from `pg_locks` while the request runs.
 *
 * The file is one channel's: path targets, every tenth row a product by SKU (resolved through the
 * catalogue's address source within the administrator's visibility), rows without `status`
 * among them, and a share of `if_not_found` rows.
 *
 * Tuning knobs (env):
 *   PERF_IMPORT_ROWS      — rows in the file (default 50000)
 *   PERF_IMPORT_PRODUCTS  — products named by SKU, every tenth row (default 5000)
 *   PERF_IMPORT_BUDGET_MS — the budget of each of the two runs (default 60000)
 *   PERF_RUN              — set to 'true' to run at all
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const rowCount = Number(process.env['PERF_IMPORT_ROWS'] ?? '50000');
const productCount = Number(process.env['PERF_IMPORT_PRODUCTS'] ?? '5000');
const budgetMs = Number(process.env['PERF_IMPORT_BUDGET_MS'] ?? '60000');

const ADMIN = { b2b_session: 'stub-admin-session' };

interface Report {
  imported: number;
  summary: { created: number; updated: number; unchanged: number; deleted: number; skipped: number; refused: number };
  rows: Array<{ rowNumber: number; code?: string }>;
  importId?: string;
}

describe.skipIf(!shouldRun)('url_redirects import — 50 000 rows (213 T082, SC-003)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channelId = randomUUID();
  const channelCode = `urib-${tag}`;
  let csv = '';
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 import bench"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelId, channelCode],
    );
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, created_at, updated_at)
       select gen_random_uuid(), 'URIB-' || ? || '-' || g, 'urib-' || ? || '-' || g, 'simple', 'active', 'Bench product', null, now(), now()
       from generate_series(1, ?) g`,
      [tag, tag, productCount],
    );
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) select ?, id from products where sku like ?`, [
      channelId,
      `URIB-${tag}-%`,
    ]);
    await sql('analyze');

    const lines = ['channel,source,target_type,target,status,applies,note'];
    for (let n = 1; n <= rowCount; n++) {
      const product = n % 10 === 0 && n / 10 <= productCount;
      const status = n % 3 === 0 ? '' : n % 3 === 1 ? '301' : '308';
      const applies = n % 4 === 0 ? 'if_not_found' : 'always';
      lines.push(
        product
          ? `${channelCode},/legacy-${tag}/item-${n}.html,product,URIB-${tag}-${n / 10},${status},${applies},`
          : `${channelCode},/legacy-${tag}/item-${n}.html,path,/new-${tag}/item-${n},${status},${applies},bench row ${n}`,
      );
    }
    csv = lines.join('\n');
  }, 600_000);

  afterAll(async () => {
    if (h !== undefined) {
      await sql('delete from url_redirect_rules where source_path like ?', [`/legacy-${tag}/%`]);
      await teardownBackendServer(h);
    }
  });

  const post = (query: string) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/import/url-redirects?${query}`,
      headers: { 'content-type': 'text/csv' },
      cookies: ADMIN,
      payload: csv,
    });

  it(`dry-runs ${rowCount} rows within the budget, writing nothing`, async () => {
    const started = performance.now();
    const res = await post('dryRun=true&fileName=bench.csv');
    const elapsed = performance.now() - started;
    console.warn(`[perf] url_redirects import dry run: ${rowCount} rows in ${Math.round(elapsed)} ms (budget ${budgetMs} ms)`);
    expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
    const report = res.json().data as Report;
    expect(report.summary).toEqual({ created: rowCount, updated: 0, unchanged: 0, deleted: 0, skipped: 0, refused: 0 });
    const [dryRunRow] = (await sql('select count(*)::int as count from url_redirect_rules where source_path like ?', [`/legacy-${tag}/%`])) as Array<{
      count: number;
    }>;
    expect(dryRunRow?.count).toBe(0);
    expect(elapsed).toBeLessThan(budgetMs);
  }, 600_000);

  /**
   * Samples every `everyMs` whether a session holds `url_redirects:rules`, until `stop()`; answers
   * the span between the first and the last sample that saw it held.
   */
  function sampleRulesLock(everyMs: number): { stop(): Promise<number | null> } {
    let running = true;
    let first: number | null = null;
    let last: number | null = null;
    const loop = (async () => {
      const em = h.em().fork();
      while (running) {
        const [row] = (await em
          .getConnection()
          .execute(
            `select exists(select 1 from pg_locks l
              where l.locktype = 'advisory' and l.granted and l.objsubid = 1
                and l.database = (select oid from pg_database where datname = current_database())
                and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('url_redirects:rules', 0)) as held`,
          )) as Array<{ held: boolean }>;
        if (row?.held === true) {
          const now = performance.now();
          first ??= now;
          last = now;
        }
        await new Promise((resolve) => setTimeout(resolve, everyMs));
      }
    })();
    return {
      async stop() {
        running = false;
        await loop;
        return first === null || last === null ? null : last - first;
      },
    };
  }

  it(`applies ${rowCount} rows as one import within the budget`, async () => {
    const sampler = sampleRulesLock(20);
    const started = performance.now();
    const res = await post('fileName=bench.csv');
    const elapsed = performance.now() - started;
    const held = await sampler.stop();
    console.warn(`[perf] url_redirects import apply: ${rowCount} rows in ${Math.round(elapsed)} ms (budget ${budgetMs} ms)`);
    console.warn(`[perf] url_redirects import apply: url_redirects:rules held ${held === null ? 'not seen' : `~${Math.round(held)} ms`} (sampled every 20 ms)`);
    expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
    const report = res.json().data as Report;
    expect(report.summary.created).toBe(rowCount);
    expect(report.importId).toEqual(expect.any(String));
    const [appliedRow] = (await sql('select count(*)::int as count from url_redirect_rules where source_path like ? and import_id = ?', [
      `/legacy-${tag}/%`,
      report.importId,
    ])) as Array<{ count: number }>;
    expect(appliedRow?.count).toBe(rowCount);
    expect(elapsed).toBeLessThan(budgetMs);
  }, 600_000);
});
