// perf-weight: fast — about 50 s locally (2026-12-27: seeding 50 000 opportunities and 500 000 history rows, then 10 detects and 20 page reads; the board and list reads were added 2026-12-28); not yet timed on the CI runner.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { OpportunityBoardResponseSchema, OpportunityListResponseSchema } from '@endora-commerce/contracts';
import {
  CRM_ADMIN,
  CRM_API,
  createCrmOpportunity,
  restoreDefaultCrmWorkflow,
  seedCrmOrganization,
  seedCrmSalesRep,
} from '../../helpers/seed-crm.js';
import type { OpportunityStallService } from '../../../../packages/modules/crm/src/backend/services/opportunity-stall-service.js';
import { OpportunityStallMarks } from '../../../../packages/modules/crm/src/backend/services/opportunity-stall-marks.js';

/**
 * `specs/224-crm-stalled-opportunities/` T051, SC-004 — the stall job's detection and the
 * summary marks at 50 000 open opportunities.
 *
 * 50 000 opportunities spread over three open statuses with idle thresholds (`qualified` 7 d,
 * `proposal` 14 d, `negotiation` 30 d) and over ten organizations, ten history rows each, the current
 * stay begun between 0 and 60 days ago — so roughly half are stalled. Measured:
 *
 * - **detect** — the stall job's one insert-select over every opportunity, run on a table with no
 *   facts (the facts it writes are deleted between runs, so each run does the whole work);
 * - **marks** — the one statement that reads the stall and overdue marks of a 50-row page;
 * - **list** — `GET /opportunities?stalled=true&limit=50` through the real route;
 * - **list and board, as read** — `GET /opportunities?limit=50` and `GET /board`, each unfiltered and
 *   with `stalled=true`, by an administrator who reaches every organization and by a representative
 *   confined to one of the ten — whose reads must cost what that organization holds, not the platform.
 *
 * Tuning knobs (env):
 *   PERF_RUN                       — set to 'true' to run; otherwise skipped.
 *   PERF_CRM_STALL_OPPORTUNITIES   — opportunities seeded (default 50 000)
 *   PERF_ITERATIONS                — runs measured per statement (default 10)
 *   PERF_CRM_STALL_DETECT_P95_MS   — p95 budget of detect (default 5 000)
 *   PERF_CRM_STALL_PAGE_P95_MS     — p95 budget of the marks statement and the list (default 500)
 *   PERF_CRM_STALL_BOARD_P95_MS    — p95 budget of each list and board read (default 1 000)
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const opportunityCount = Number(process.env['PERF_CRM_STALL_OPPORTUNITIES'] ?? '50000');
const iterations = Number(process.env['PERF_ITERATIONS'] ?? '10');
const detectBudget = Number(process.env['PERF_CRM_STALL_DETECT_P95_MS'] ?? '5000');
const pageBudget = Number(process.env['PERF_CRM_STALL_PAGE_P95_MS'] ?? '500');
const boardBudget = Number(process.env['PERF_CRM_STALL_BOARD_P95_MS'] ?? '1000');

function percentile(samples: number[], share: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
}

function p95(samples: number[]): number {
  return percentile(samples, 0.95);
}

async function timed(run: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  await run();
  return performance.now() - started;
}

describe.skipIf(!shouldRun)('crm — stall detection at 50 000 opportunities (T051)', () => {
  let h: BackendServerHandle;
  let templateId: string;
  let organizations: string[];
  let confined: { cookies: { b2b_session: string }; undo: () => void };
  const sql = <T = unknown>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    for (const [code, days] of [['qualified', 7], ['proposal', 14], ['negotiation', 30]] as const) {
      await sql(
        `update "crm_opportunity_statuses" set "stall_threshold_days" = ?, "stall_threshold_set_at" = '2000-01-01T00:00:00Z' where "code" = ?`,
        [days, code],
      );
    }
    templateId = (await createCrmOpportunity(h, { title: 'Stall perf template' })).id;
    organizations = [];
    for (let index = 0; index < 10; index += 1) organizations.push(await seedCrmOrganization(h.em(), `stall-perf-${index}`));
    confined = await seedCrmSalesRep(h.em(), [organizations[0]!], ['crm:read']);

    // Every column of the template row, but the identity, the number and the status.
    const columns = (
      await sql<Array<{ column_name: string }>>(
        `select "column_name" from information_schema.columns where "table_name" = 'crm_opportunities' and "table_schema" = current_schema()`,
      )
    )
      .map((row) => row.column_name)
      .filter((name) => !['id', 'number', 'status_code', 'expected_close_date', 'organization_id'].includes(name));
    const quoted = columns.map((name) => `"${name}"`).join(', ');
    await sql(
      `insert into "crm_opportunities" ("id", "number", "status_code", "expected_close_date", "organization_id", ${quoted})
       select gen_random_uuid(), 'OPP-PERF-' || lpad(g::text, 7, '0'),
              (array['qualified', 'proposal', 'negotiation'])[1 + g % 3],
              case when g % 5 = 0 then current_date - (g % 40) else null end,
              (?::uuid[])[1 + (g / 3) % 10],
              ${quoted}
         from generate_series(1, ?) g cross join (select * from "crm_opportunities" where "id" = ?) t`,
      [`{${organizations.join(',')}}`, opportunityCount, templateId],
    );
    // Ten rows each; the last is the current stay, begun 0–60 days ago.
    await sql(
      `insert into "crm_opportunity_status_history" ("id", "opportunity_id", "from_status_code", "to_status_code", "changed_at", "cause")
       select gen_random_uuid(), o."id", null,
              case when n = 10 then o."status_code" else 'new' end,
              now() - make_interval(days => (abs(hashtext(o."id"::text)) % 60) + (10 - n) * 61),
              case when n = 1 then 'created' else 'manual' end
         from "crm_opportunities" o cross join generate_series(1, 10) n
        where o."number" like 'OPP-PERF-%'`,
    );
    // A table the application has lived with has been vacuumed: its visibility map is set, as
    // autovacuum keeps it, and an index-only read is priced and run as one.
    await sql('vacuum (analyze) "crm_opportunities"');
    await sql('vacuum (analyze) "crm_opportunity_status_history"');
  }, 600_000);

  afterAll(async () => {
    confined?.undo();
    await sql(`delete from "crm_opportunities" where "number" like 'OPP-PERF-%' or "id" = ?`, [templateId]);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  }, 600_000);

  it('detects every stall in one statement within budget', async () => {
    const service = h.container.resolve('crmOpportunityStallService') as OpportunityStallService;
    const samples: number[] = [];
    let recorded = 0;
    for (let index = 0; index < iterations; index += 1) {
      await sql('delete from "crm_opportunity_stalls"');
      samples.push(
        await timed(async () => {
          recorded = await enterSystemScope('perf: crm stall detection', () => service.detect(new Date(), false));
        }),
      );
    }
    console.info(`[perf] crm stall detect: recorded=${recorded} p95=${p95(samples).toFixed(1)} ms samples=${samples.map((s) => s.toFixed(0)).join(',')}`);
    expect(recorded).toBeGreaterThan(opportunityCount / 4);
    expect(p95(samples)).toBeLessThan(detectBudget);
  }, 600_000);

  it('reads the marks of a 50-row page in one statement, and lists the stalled within budget', async () => {
    const page = (
      await sql<Array<{ id: string }>>(`select "id" from "crm_opportunities" where "number" like 'OPP-PERF-%' order by "id" limit 50`)
    ).map((row) => row.id);
    const marks = new OpportunityStallMarks({ reportingTimeZone: async () => 'Europe/Warsaw', quoteLedOn: async () => false });
    const markSamples: number[] = [];
    for (let index = 0; index < iterations; index += 1) {
      markSamples.push(await timed(() => marks.marks(h.em().fork(), page)));
    }
    const listSamples: number[] = [];
    // One read first, unmeasured: the first after the detect runs above reads a cold cache.
    await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities?stalled=true&limit=50`, cookies: CRM_ADMIN });
    for (let index = 0; index < iterations; index += 1) {
      listSamples.push(
        await timed(async () => {
          const response = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities?stalled=true&limit=50`, cookies: CRM_ADMIN });
          expect(response.statusCode).toBe(200);
        }),
      );
    }
    console.info(`[perf] crm stall marks (50 rows): p95=${p95(markSamples).toFixed(1)} ms; list stalled=true limit 50: p95=${p95(listSamples).toFixed(1)} ms samples=${listSamples.map((s) => s.toFixed(0)).join(',')}`);
    expect(p95(markSamples)).toBeLessThan(pageBudget);
    expect(p95(listSamples)).toBeLessThan(pageBudget);
  }, 600_000);

  it('reads the list and the board, unfiltered and stalled only, within budget', async () => {
    const readers = [
      { name: 'every organization', cookies: CRM_ADMIN },
      { name: 'one organization', cookies: confined.cookies },
    ];
    const reads = [
      { name: 'list', path: '/opportunities?limit=50' },
      { name: 'list stalled=true', path: '/opportunities?limit=50&stalled=true' },
      { name: 'board', path: '/board' },
      { name: 'board stalled=true', path: '/board?stalled=true' },
    ];
    const budgets: Array<{ label: string; p95: number }> = [];
    for (const reader of readers) {
      for (const read of reads) {
        const samples: number[] = [];
        let rows = '';
        for (let index = 0; index < iterations; index += 1) {
          samples.push(
            await timed(async () => {
              const response = await h.app.inject({ method: 'GET', url: `${CRM_API}${read.path}`, cookies: reader.cookies });
              expect(response.statusCode, response.body).toBe(200);
              if (read.name.startsWith('board')) {
                const columns = OpportunityBoardResponseSchema.parse(response.json()).data.columns;
                const counted = columns.reduce((sum, column) => sum + column.count, 0);
                const stalled = columns.reduce((sum, column) => sum + (column.stalledCount ?? 0), 0);
                rows = `${counted} counted, ${stalled} stalled, ${columns.reduce((sum, column) => sum + column.items.length, 0)} cards`;
              } else {
                rows = `${OpportunityListResponseSchema.parse(response.json()).data.length} on the page`;
              }
            }),
          );
        }
        const label = `${read.name} (${reader.name})`;
        console.info(
          `[perf] crm ${label}: rows=${rows}; p50=${percentile(samples, 0.5).toFixed(1)} ms p95=${p95(samples).toFixed(1)} ms samples=${samples.map((s) => s.toFixed(0)).join(',')}`,
        );
        budgets.push({ label, p95: p95(samples) });
      }
    }
    for (const budget of budgets) expect(budget.p95, budget.label).toBeLessThan(boardBudget);
  }, 600_000);
});
