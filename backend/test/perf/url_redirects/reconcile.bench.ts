// perf-weight: heavy — not yet measured on the CI runner; seeds 10 000 CMS pages on three channels and runs three reconcile passes of 90 000 addresses; see the T091a note in specs/213-url-redirects/tasks.md.
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T091a (plan § Risks, research R-8) — one periodic reconcile pass over
 * 90 000 tracked addresses within 60 s: 10 000 CMS pages, each served on three channels in three
 * languages, read through the real `cms_page` source (`listAddresses`, pages of 1 000) and compared
 * with `url_redirect_known_addresses`.
 *
 * Three passes are timed: the first, which records 90 000 known rows; a steady one, which finds
 * nothing changed — the pass every 15 minutes is, almost always; and one after 1 000 pages were
 * renamed, which records 9 000 moves through `url_redirect.automatic.record`, one Command per page.
 *
 * CMS pages rather than a source registered by the bench: the cost worth measuring is the owner's
 * paged read as much as this module's comparison, and 10 000 pages seed in a few seconds by SQL.
 *
 * Tuning knobs (env):
 *   PERF_RECONCILE_PAGES     — CMS pages (default 10000; × 3 channels × 3 languages addresses)
 *   PERF_RECONCILE_MOVED     — pages renamed before the third pass (default 1000)
 *   PERF_RECONCILE_BUDGET_MS — the budget of each pass (default 60000)
 *   PERF_RUN                 — set to 'true' to run at all
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const pageCount = Number(process.env['PERF_RECONCILE_PAGES'] ?? '10000');
const movedCount = Number(process.env['PERF_RECONCILE_MOVED'] ?? '1000');
const budgetMs = Number(process.env['PERF_RECONCILE_BUDGET_MS'] ?? '60000');
const LANGUAGES = ['en-US', 'pl-PL', 'de-DE'];

describe.skipIf(!shouldRun)('url_redirects reconcile — 90 000 tracked addresses (213 T091a)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channels = [randomUUID(), randomUUID(), randomUUID()];
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const reconcile = () =>
    h.container.resolve<{ periodic(): Promise<{ pages: number; recorded: number; deferred: number }> }>('urlRedirectReconcileService');
  const count = async (text: string, params: unknown[]) => ((await sql(text, params)) as Array<{ n: number }>)[0]!.n;

  async function timed(label: string): Promise<{ ms: number; report: { pages: number; recorded: number; deferred: number } }> {
    const started = performance.now();
    const report = await reconcile().periodic();
    const ms = performance.now() - started;
    console.log(`[reconcile bench] ${label}: ${(ms / 1000).toFixed(1)} s, ${report.pages} pages, ${report.recorded} record Commands, ${report.deferred} deferred`);
    return { ms, report };
  }

  beforeAll(async () => {
    h = await setupBackendServer({
      moduleOverrides: {
        urlRedirectReconcileQueue: { add: async () => ({}), close: async () => undefined, upsertJobScheduler: async () => undefined },
        urlRedirectReconcileKeyPrefix: `url_redirects:bench-${tag}:`,
      },
    });
    for (const id of channels) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, prefix_default_language, created_at, updated_at)
         values (?, ?, '{"en-US":"213 reconcile bench"}'::jsonb, 'en-US', ?::jsonb, '["PLN"]'::jsonb, 'PLN', true, false, now(), now())`,
        [id, `urb-${id.slice(0, 8)}`, JSON.stringify(LANGUAGES)],
      );
    }
    const content = JSON.stringify({ languages: Object.fromEntries(LANGUAGES.map((l) => [l, { root: { props: {} }, content: [] }])) });
    await sql(
      `insert into cms_pages
        (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
         name, slug, active, description, meta_title, meta_description, meta_keywords, content, languages, translations, version)
       select gen_random_uuid(), 'urb-' || ? || '-path-' || g, 'published', '{"en-US":"t"}'::jsonb, '{"en-US":""}'::jsonb, now(), null, now(), now(),
              'Bench page ' || g, 'urb-' || ? || '-' || g, true, null, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, ?::jsonb, ?::jsonb, '{}'::jsonb, 1
         from generate_series(1, ?) g`,
      [tag, tag, content, JSON.stringify(LANGUAGES), pageCount],
    );
    await sql(
      `insert into cms_page_sales_channels (page_id, sales_channel_id, slug)
       select p.id, c.id, p.slug from cms_pages p cross join (select unnest(array[?, ?, ?]::uuid[]) as id) c where p.slug like ?`,
      [...channels, `urb-${tag}-%`],
    );
    await sql('analyze');
  }, 600_000);

  afterAll(async () => {
    if (h) {
      await sql(`delete from url_redirect_rules where sales_channel_id = any(array[?, ?, ?]::uuid[])`, channels);
      await sql(`delete from url_redirect_known_addresses where sales_channel_id = any(array[?, ?, ?]::uuid[])`, channels);
      await sql(`delete from cms_page_sales_channels where sales_channel_id = any(array[?, ?, ?]::uuid[])`, channels);
      await sql(`delete from cms_pages where slug like ? or slug like ?`, [`urb-${tag}-%`, `urb2-${tag}-%`]);
      await sql(`delete from sales_channels where id = any(array[?, ?, ?]::uuid[])`, channels);
      await teardownBackendServer(h);
    }
  }, 600_000);

  it(`records, then re-reads, then records moves of ${pageCount * channels.length * LANGUAGES.length} addresses, each pass within the budget`, async () => {
    const tracked = pageCount * channels.length * LANGUAGES.length;
    const inBench = `sales_channel_id = any(array[?, ?, ?]::uuid[])`;

    const first = await timed('first pass (records every known row)');
    expect(await count(`select count(*)::int as n from url_redirect_known_addresses where ${inBench}`, channels)).toBe(tracked);

    const steady = await timed('steady pass (nothing changed)');
    expect(steady.report.recorded).toBe(0);

    await sql(
      `update cms_page_sales_channels s set slug = 'urb2-' || substr(s.slug, 5)
         where s.page_id in (select id from cms_pages where slug like ? order by slug limit ?)`,
      [`urb-${tag}-%`, movedCount],
    );
    const moved = await timed(`pass after ${movedCount} pages were renamed`);
    expect(await count(`select count(*)::int as n from url_redirect_rules where origin = 'automatic' and ${inBench}`, channels)).toBe(
      movedCount * channels.length * LANGUAGES.length,
    );
    expect(moved.report.deferred).toBe(0);

    for (const pass of [first, steady, moved]) expect(pass.ms).toBeLessThan(budgetMs);
  }, 900_000);
});
