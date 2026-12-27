// perf-weight: fast — 17.7 s of tests (56 s with the harness start) on a local PostgreSQL, 2026-12-23: 2 015 categories on three channels, four whole-type category passes; not yet measured on the CI runner; see the T041c note in specs/213-url-redirects/tasks.md.
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T041c — one whole-type pass of the category reconcile: the drain of
 * type `category` with `'*'` pending, which is what `category.deleted.v1` asks for; and of one
 * channel's pass, which a category's `sales_channels.membership_changed` asks for (issue #2966). It pages catalog's `category` source (`listAddresses`) on
 * every active channel and compares with `url_redirect_known_addresses`.
 *
 * The tree has four levels, 5 roots × 6 × 6 × 10 = 2 015 categories, on three channels in two
 * languages, under issue #2680's channel rule in its three shapes: `open` has no category
 * assignment (it shows every category), `full` has every bench category assigned, and `part` has
 * the subtrees of three roots of five assigned. One category in ten has a pl-PL key on `open`.
 *
 * The first pass records every known row; the next three find nothing changed, and their median is
 * the figure to read. Every active channel of the test database is read, so the harness's own
 * catalogue is in the pass too; the log line names how many addresses each pass compared.
 *
 * Tuning knobs (env):
 *   PERF_CATEGORY_RECONCILE_BUDGET_MS — the budget of each pass (default 60000)
 *   PERF_RUN                          — set to 'true' to run at all
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const budgetMs = Number(process.env['PERF_CATEGORY_RECONCILE_BUDGET_MS'] ?? '60000');
const LANGUAGES = ['en-US', 'pl-PL'];
/** Children per category at each level below the roots, and the number of roots. */
const ROOTS = 5;
const FANOUT = [6, 6, 10] as const;

describe.skipIf(!shouldRun)('url_redirects category reconcile — one whole-type pass over a 2 015-category tree (213 T041c)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().replace(/-/g, '').slice(0, 8);
  const prefix = `url_redirects:bench-cat-${tag}:`;
  const channels = { open: randomUUID(), full: randomUUID(), part: randomUUID() };
  const channelIds = Object.values(channels);
  const sql = <T = unknown>(text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params) as Promise<T>;
  const slugPrefix = `crb-${tag}-`;
  const reconcile = () =>
    h.container.resolve<{ drain(entityType: string): Promise<{ pages: number; recorded: number; deferred: number }> }>('urlRedirectReconcileService');

  async function wholeTypePass(label: string, channelId?: string): Promise<{ ms: number; compared: number; recorded: number }> {
    if (channelId === undefined) await h.redis.sadd(`${prefix}reconcile-pending:category`, '*');
    else await h.redis.sadd(`${prefix}reconcile-pending-channels:category`, channelId);
    const known = async () => Number((await sql<Array<{ n: string }>>(`select count(*)::text as n from url_redirect_known_addresses where entity_type = 'category'`))[0]!.n);
    const started = performance.now();
    const report = await reconcile().drain('category');
    const ms = performance.now() - started;
    const compared = await known();
    console.warn(`[category reconcile bench] ${label}: ${(ms / 1000).toFixed(2)} s, ${report.pages} pages, ${report.recorded} record Commands, ${compared} known category addresses`);
    return { ms, compared, recorded: report.recorded };
  }

  beforeAll(async () => {
    h = await setupBackendServer({
      moduleOverrides: {
        urlRedirectReconcileQueue: { add: async () => ({}), close: async () => undefined, upsertJobScheduler: async () => undefined },
        urlRedirectReconcileKeyPrefix: prefix,
      },
    });
    for (const [name, id] of Object.entries(channels)) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, prefix_default_language, created_at, updated_at)
         values (?, ?, '{"en-US":"213 category reconcile bench"}'::jsonb, 'en-US', ?::jsonb, '["PLN"]'::jsonb, 'PLN', true, false, now(), now())`,
        [id, `crb-${tag}-${name}`, JSON.stringify(LANGUAGES)],
      );
    }
    // Level 1: the roots; each further level takes `FANOUT[level - 2]` children per parent.
    await sql(
      `insert into categories (id, parent_category_id, name, slug, sort_order, is_active, custom_field_values, created_at, updated_at)
       select gen_random_uuid(), null, '{"en-US":"Bench"}'::jsonb, ? || 'l1-' || g, 0, true, '{}'::jsonb, now(), now()
         from generate_series(1, ?) g`,
      [slugPrefix, ROOTS],
    );
    let parents = ROOTS;
    for (const [index, fanout] of FANOUT.entries()) {
      const level = index + 2;
      await sql(
        `insert into categories (id, parent_category_id, name, slug, sort_order, is_active, custom_field_values, created_at, updated_at)
         select gen_random_uuid(), p.id, '{"en-US":"Bench"}'::jsonb, ? || 'l' || ? || '-' || g, 0, true, '{}'::jsonb, now(), now()
           from generate_series(1, ?) g
           join categories p on p.slug = ? || 'l' || ? || '-' || ((g - 1) / ? + 1)`,
        [slugPrefix, level, parents * fanout, slugPrefix, level - 1, fanout],
      );
      parents *= fanout;
    }
    // `full`: every bench category; `part`: the subtrees of roots 1 to 3.
    await sql(
      `insert into sales_channel_categories (sales_channel_id, category_id) select ?, id from categories where slug like ?`,
      [channels.full, `${slugPrefix}%`],
    );
    await sql(
      `with recursive "down" as (
         select id from categories where slug in (? || 'l1-1', ? || 'l1-2', ? || 'l1-3')
         union all
         select c.id from categories c join "down" d on c.parent_category_id = d.id
       )
       insert into sales_channel_categories (sales_channel_id, category_id) select ?, id from "down"`,
      [slugPrefix, slugPrefix, slugPrefix, channels.part],
    );
    await sql(
      `insert into category_url_keys (id, category_id, sales_channel_id, language_code, key, created_at, updated_at)
       select gen_random_uuid(), id, ?, 'pl-PL', slug || '-pl', now(), now()
         from (select id, slug, row_number() over (order by slug) as n from categories where slug like ?) c
        where c.n % 10 = 0`,
      [channels.open, `${slugPrefix}%`],
    );
    await sql('analyze');
  }, 600_000);

  afterAll(async () => {
    if (h) {
      const inBench = `any(array[?, ?, ?]::uuid[])`;
      await sql(`delete from url_redirect_rules where sales_channel_id = ${inBench}`, channelIds);
      await sql(`delete from url_redirect_known_addresses where sales_channel_id = ${inBench}`, channelIds);
      await sql(
        `delete from url_redirect_known_addresses where entity_type = 'category' and entity_id in (select id from categories where slug like ?)`,
        [`${slugPrefix}%`],
      );
      await sql(`delete from sales_channel_categories where sales_channel_id = ${inBench}`, channelIds);
      await sql(`delete from category_url_keys where sales_channel_id = ${inBench}`, channelIds);
      for (let level = FANOUT.length + 1; level >= 1; level -= 1) await sql(`delete from categories where slug like ?`, [`${slugPrefix}l${level}-%`]);
      await sql(`delete from sales_channels where id = ${inBench}`, channelIds);
      const keys = await h.redis.keys(`${prefix}*`);
      if (keys.length > 0) await h.redis.del(keys);
      await teardownBackendServer(h);
    }
  }, 600_000);

  it('records the tree once, then re-reads it three times, each pass within the budget', async () => {
    const total = Number((await sql<Array<{ n: string }>>(`select count(*)::text as n from categories where slug like ?`, [`${slugPrefix}%`]))[0]!.n);
    expect(total).toBe(ROOTS + ROOTS * 6 + ROOTS * 36 + ROOTS * 360);

    const first = await wholeTypePass('first pass (records every known row)');
    const own = async (channelId: string) =>
      Number(
        (
          await sql<Array<{ n: string }>>(
            `select count(*)::text as n from url_redirect_known_addresses k join categories c on c.id = k.entity_id
              where k.entity_type = 'category' and k.sales_channel_id = ? and c.slug like ?`,
            [channelId, `${slugPrefix}%`],
          )
        )[0]!.n,
      );
    expect(await own(channels.open)).toBe(total * LANGUAGES.length);
    expect(await own(channels.full)).toBe(total * LANGUAGES.length);
    expect(await own(channels.part)).toBe((3 * total) / ROOTS * LANGUAGES.length);

    const steady = [];
    for (let run = 1; run <= 3; run += 1) steady.push(await wholeTypePass(`steady pass ${run} (nothing changed)`));
    for (const pass of steady) expect(pass.recorded).toBe(0);
    const median = [...steady].map((pass) => pass.ms).sort((a, b) => a - b)[1]!;
    console.warn(`[category reconcile bench] steady median: ${(median / 1000).toFixed(2)} s`);

    const one = [];
    for (let run = 1; run <= 3; run += 1) one.push(await wholeTypePass(`one channel ${run} (nothing changed)`, channels.full));
    const oneMedian = [...one].map((pass) => pass.ms).sort((a, b) => a - b)[1]!;
    console.warn(`[category reconcile bench] one channel median: ${(oneMedian / 1000).toFixed(2)} s`);

    for (const pass of [first, ...steady, ...one]) expect(pass.ms).toBeLessThan(budgetMs);
  }, 900_000);
});
