// perf-weight: fast — not yet measured on the CI runner; 15 s on a dev box at the default corpus (compile 3.9 s cold, 3.7 s warm, 2026-12-18).
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CompiledRedirectMap } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T044 — one channel's compile at the size the spec budgets
 * (plan.md § Performance goals): 50 000 exact rules, 20 000 of them with a product as target,
 * and 1 000 pattern rules ⇒ the compile, end to end through `urlRedirectCompileService.compile`
 * (rules read under the channel lock, owners asked in batches, live sources classified, loops
 * checked, the state row and both Redis tiers written), within 10 s.
 *
 * The rules are inserted with SQL: the bench measures the compile, and 51 000 rule Commands
 * would measure the Command Bus.
 *
 * Tuning knobs (env):
 *   PERF_COMPILE_EXACT     — exact rules (default 50000)
 *   PERF_COMPILE_ENTITY    — of those, rules with a product target, one product each (default 20000)
 *   PERF_COMPILE_PATTERN   — pattern rules (default 1000)
 *   PERF_COMPILE_LOOPS     — pairs of the path rules that point at each other (default 0; #3280)
 *   PERF_COMPILE_BUDGET_MS — the budget (default 10000)
 *   PERF_RUN               — set to 'true' to run at all
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const exactCount = Number(process.env['PERF_COMPILE_EXACT'] ?? '50000');
const entityCount = Number(process.env['PERF_COMPILE_ENTITY'] ?? '20000');
const patternCount = Number(process.env['PERF_COMPILE_PATTERN'] ?? '1000');
const loopCount = Number(process.env['PERF_COMPILE_LOOPS'] ?? '0');
const budgetMs = Number(process.env['PERF_COMPILE_BUDGET_MS'] ?? '10000');

describe.skipIf(!shouldRun)('url_redirects compile — one channel at the budgeted size (213 T044)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channelId = randomUUID();
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 compile bench"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelId, `urcb-${tag}`],
    );
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, created_at, updated_at)
       select gen_random_uuid(), 'URCB-' || ? || '-' || g, 'urcb-' || ? || '-' || g, 'simple', 'active', 'Bench product', null, now(), now()
       from generate_series(1, ?) g`,
      [tag, tag, entityCount],
    );
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) select ?, id from products where sku like ?`, [
      channelId,
      `URCB-${tag}-%`,
    ]);
    // Exact rules: the first `entityCount` name one product each, the rest a path.
    await sql(
      `with numbered as (
         select (row_number() over (order by sku))::int as g, id from products where sku like ?
       )
       insert into url_redirect_rules
         (id, sales_channel_id, language_code, match_type, source_path, source_path_folded, source_query, source_query_key,
          source_display, query_handling, applies, status_code, target_kind, target_path, target_url, target_entity_type,
          target_entity_id, keep_remainder, enabled, origin, natural_key_hash, hit_count, version, created_at, updated_at)
       select gen_random_uuid(), ?, null, 'exact', '/bench-' || ? || '-' || g, '/bench-' || ? || '-' || g, null, '',
              '/bench-' || ? || '-' || g, 'ignore', 'always', 301,
              case when n.id is null then 'path' else 'entity' end,
              case when n.id is null then '/to-' || ? || '-' || g else null end,
              null,
              case when n.id is null then null else 'product' end,
              n.id, false, true, 'import',
              encode(sha256(convert_to(?::text || chr(10) || chr(10) || 'exact' || chr(10) || '/bench-' || ? || '-' || g || chr(10), 'UTF8')), 'hex'),
              0, 1, now(), now()
       from generate_series(1, ?) g left join numbered n using (g)`,
      [`URCB-${tag}-%`, channelId, tag, tag, tag, tag, channelId, tag, exactCount],
    );
    await sql(
      `insert into url_redirect_rules
         (id, sales_channel_id, language_code, match_type, source_path, source_path_folded, source_query, source_query_key,
          source_display, query_handling, applies, status_code, target_kind, target_path, target_url, target_entity_type,
          target_entity_id, keep_remainder, enabled, origin, natural_key_hash, hit_count, version, created_at, updated_at)
       select gen_random_uuid(), ?, null, 'pattern', '/pat-' || ? || '-' || g || '/*', '/pat-' || ? || '-' || g || '/*', null, '',
              '/pat-' || ? || '-' || g || '/*', 'ignore', 'always', 301, 'path', '/to-pat-' || ? || '/$1', null, null,
              null, false, true, 'import',
              encode(sha256(convert_to(?::text || chr(10) || chr(10) || 'pattern' || chr(10) || '/pat-' || ? || '-' || g || '/*' || chr(10), 'UTF8')), 'hex'),
              0, 1, now(), now()
       from generate_series(1, ?) g`,
      [channelId, tag, tag, tag, tag, channelId, tag, patternCount],
    );
    // The last `2 * loopCount` path rules become pairs that point at each other: one loop per pair.
    if (loopCount > 0) {
      await sql(
        `update url_redirect_rules r set target_path = '/bench-' || ? || '-' || (case when g % 2 = 0 then g + 1 else g - 1 end)
           from generate_series((? - 2 * ?)::int, (? - 1)::int) g
          where r.sales_channel_id = ? and r.source_path = '/bench-' || ? || '-' || g`,
        [tag, exactCount - (exactCount % 2), loopCount, exactCount - (exactCount % 2), channelId, tag],
      );
    }
    await sql('analyze');
  }, 600_000);

  afterAll(async () => {
    if (h) {
      await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [channelId]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channelId]);
      await sql(`delete from sales_channel_products where sales_channel_id = ?`, [channelId]);
      await sql(`delete from products where sku like ?`, [`URCB-${tag}-%`]);
      await sql(`delete from sales_channels where id = ?`, [channelId]);
      await teardownBackendServer(h);
    }
  });

  it(
    'compiles within the budget, every rule placed',
    async () => {
      const service = h.container.resolve<{
        compile(channelId: string): Promise<{ counts: { rules: number; exact: number; pattern: number }; byteSize: number } | null>;
        publicMap(channelId: string): Promise<CompiledRedirectMap>;
      }>('urlRedirectCompileService');
      const timings: number[] = [];
      let result: Awaited<ReturnType<typeof service.compile>> = null;
      // A cold compile, then a warm one (the same rules, nothing changed).
      for (let run = 0; run < 2; run++) {
        const started = performance.now();
        result = await service.compile(channelId);
        timings.push(performance.now() - started);
      }
      // A compile that placed nothing would be the fastest one: count before timing.
      expect(result?.counts).toMatchObject({ rules: exactCount + patternCount - loopCount, exact: exactCount - loopCount, pattern: patternCount });
      const map = await service.publicMap(channelId);
      expect(map.rules.id.length).toBe(exactCount + patternCount - loopCount);
      console.warn(
        `[213 T044] compile of ${exactCount} exact (${entityCount} entity) + ${patternCount} pattern rules, ${loopCount} loops: ` +
          `cold ${timings[0]!.toFixed(0)} ms, warm ${timings[1]!.toFixed(0)} ms, public map ${(result!.byteSize / 1024 / 1024).toFixed(2)} MiB`,
      );
      for (const ms of timings) expect(ms).toBeLessThanOrEqual(budgetMs);
    },
    120_000,
  );
});
