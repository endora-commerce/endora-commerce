import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  OpportunityBoardResponseSchema,
  OpportunityListResponseSchema,
  OpportunityStalledNowResponseSchema,
  OpportunityStallOutcomesResponseSchema,
  OpportunityStallTrendResponseSchema,
  type OpportunityStallBucket,
  type OpportunityStalledNow,
  type OpportunityStallOutcomes,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  CRM_ADMIN,
  CRM_API,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  seedCrmOrganization,
  seedCrmSalesRep,
} from '../../helpers/seed-crm.js';
import {
  getCrmAnalytics,
  removeAnalyticsOpportunities,
  seedAnalyticsOpportunity,
  type AnalyticsOpportunitySeed,
} from '../../helpers/seed-crm-analytics.js';

/**
 * Stall analytics (`specs/224-crm-stalled-opportunities/` T105; FR-050 – FR-057, SC-002, SC-003;
 * `contracts/admin-api.md` §4): the three figures, each equal to the one computed by hand from
 * the fixtures below.
 *
 * ## The workflow
 *
 * `proposal` — threshold 7 days, win probability 40 %; `qualified` — threshold 3 days, no
 * probability; `negotiation` — neither. `A` is the Organization the confined manager reaches,
 * `B` one they do not; `R1`, `R2` are representatives.
 *
 * ## Stalled now — live Opportunities, their stays dated back from now
 *
 * | #  | Org | Cur | Value | Rep | Status since        | Expected close | Source | Stalled | Overdue |
 * | -- | --- | --- | ----- | --- | ------------------- | -------------- | ------ | ------- | ------- |
 * | S1 | A   | PLN | 1000  | R1  | proposal, 10 d      | —              | manual | yes     | —       |
 * | S2 | A   | EUR | 500   | R2  | proposal, 8 d       | 2001-01-01     | order  | yes     | yes     |
 * | S3 | A   | PLN | 2000  | —   | qualified, 5 d      | —              | manual | yes     | —       |
 * | S4 | A   | PLN | 300   | R1  | negotiation, 30 d   | 2001-01-01     | manual | —       | yes     |
 * | S5 | A   | PLN | none  | R1  | proposal, 9 d       | —              | manual | yes     | —       |
 * | S6 | B   | PLN | 50000 | R1  | proposal, 10 d      | —              | manual | yes     | —       |
 * | S7 | A   | PLN | 700   | R1  | proposal, 2 d       | —              | manual | —       | —       |
 * | S8 | A   | PLN | 900   | R1  | won                 | 2001-01-01     | manual | —       | —       |
 *
 * ## Facts — written by SQL, at the instants a case names
 *
 * | Fact | Opp | Org | Recorded (UTC)    | Origin   | Status      | Rep | Cur | Value | Prob | Opportunity now                  |
 * | ---- | --- | --- | ----------------- | -------- | ----------- | --- | --- | ----- | ---- | -------------------------------- |
 * | F5   | T1  | A   | 2025-11-20 08:00  | crossed  | proposal    | R1  | PLN | 800   | 40   | won, assigned to R2 since         |
 * | F1   | T1  | A   | 2025-12-05 10:00  | crossed  | proposal    | R1  | PLN | 1000  | 40   | (T1's first fact in December)     |
 * | F6   | T1  | A   | 2025-12-20 09:00  | crossed  | proposal    | R1  | PLN | 1500  | 40   |                                  |
 * | F2   | T2  | A*  | 2025-12-05 12:00  | baseline | qualified   | R2  | EUR | 200   | —    | lost                             |
 * | F3   | T3  | A   | 2025-12-10 23:30  | late     | negotiation | R1  | PLN | 500   | 50   | open, the same stay              |
 * | F7   | T5  | A   | 2025-12-15 09:00  | crossed  | qualified   | R2  | PLN | 400   | —    | open, a later stay               |
 * | F8   | T6  | A   | 2025-12-16 09:00  | crossed  | proposal    | R1  | PLN | 100   | 40   | closed, neither won nor lost     |
 * | F4   | T4  | B   | 2025-12-05 11:00  | crossed  | proposal    | R1  | PLN | 9000  | 40   | open, the same stay              |
 * | F9   | T4  | B   | 2025-11-10 08:00  | baseline | new         | R1  | PLN | 9000  | —    | (an earlier stay)                |
 *
 * F9 is the earliest fact of all and lies in B, so the earliest fact a reader confined to A may
 * see (F5) differs from the platform administrator's: it holds the scope of `firstRecordedAt`.
 *
 * `A*` — T2 was created in another Organization and merged into A, so it follows the survivor.
 * The open trend Opportunities sit in `negotiation`, which has no threshold, so none of them is
 * stalled now and the two halves of the file do not see each other.
 */
describe('crm — stall analytics (feature 224, PR 2)', () => {
  let h: BackendServerHandle;
  type Seeded = { cookies: { b2b_session: string }; adminUserId: string; undo: () => void };
  let manager: Seeded;
  let r1: Seeded;
  let r2: Seeded;
  let governorOfB: Seeded;
  let orgA: string;
  let orgB: string;
  let orgMerged: string;
  const seeded: string[] = [];
  const id: Record<string, string> = {};
  const undo: Array<() => void> = [];

  const DAY = 24 * 60 * 60 * 1000;
  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  const DECEMBER = { from: '2025-12-01', to: '2025-12-31' };

  const sql = <T = unknown>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;

  const seed = async (key: string, opportunity: AnalyticsOpportunitySeed) => {
    const row = await seedAnalyticsOpportunity(h.em(), { title: key, organizationId: orgA, ...opportunity });
    seeded.push(row.id);
    id[key] = row.id;
  };

  const historyOf = async (key: string) =>
    (
      await sql<Array<{ id: string; changed_at: Date }>>(
        `select "id", "changed_at" from "crm_opportunity_status_history" where "opportunity_id" = ? order by "changed_at", "id"`,
        [id[key]],
      )
    ).map((row) => ({ id: row.id, changedAt: new Date(row.changed_at) }));

  const fact = async (input: {
    opportunity: string;
    historyIndex: number;
    recordedAt: string;
    origin: 'crossed' | 'baseline' | 'late';
    statusCode: string;
    assignee: string | null;
    currency: string;
    value: string | null;
    probability: number | null;
  }) => {
    const history = await historyOf(input.opportunity);
    const stay = history[input.historyIndex];
    if (!stay) throw new Error(`${input.opportunity} has no history row ${input.historyIndex}`);
    await sql(
      `insert into "crm_opportunity_stalls"
         ("id", "opportunity_id", "status_history_id", "status_code", "entered_at", "threshold_days", "crossed_at",
          "recorded_at", "origin", "assigned_admin_user_id", "currency", "value", "win_probability", "alert_state")
       values (gen_random_uuid(), ?, ?, ?, ?, 7, ?::timestamptz - interval '1 hour', ?, ?, ?, ?, ?, ?, ?)`,
      [
        id[input.opportunity],
        stay.id,
        input.statusCode,
        stay.changedAt,
        input.recordedAt,
        input.recordedAt,
        input.origin,
        input.assignee,
        input.currency,
        input.value,
        input.probability,
        input.origin === 'crossed' ? 'bell' : 'silent',
      ],
    );
  };

  const setStatus = async (code: string, payload: Record<string, unknown>) => {
    const response = await h.app.inject({ method: 'PATCH', url: `${CRM_API}/statuses/${code}`, cookies: CRM_ADMIN, payload });
    expect(response.statusCode, response.body).toBe(200);
  };

  const setZone = async (value: string) => {
    const response = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/analytics.reporting_time_zone/value',
      cookies: CRM_ADMIN,
      payload: { scope: 'all', value },
    });
    expect(response.statusCode, response.body).toBeLessThan(300);
  };

  const ok = async (
    figure: 'stalled-now' | 'stall-trend' | 'stall-outcomes',
    query: Record<string, string | undefined>,
    cookies: Record<string, string>,
  ) => {
    const response = await getCrmAnalytics(h, figure, query, cookies);
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as unknown;
  };
  const stalledNow = async (query: Record<string, string | undefined>, cookies: Record<string, string> = manager.cookies) =>
    OpportunityStalledNowResponseSchema.parse(await ok('stalled-now', query, cookies)).data;
  const trend = async (query: Record<string, string | undefined>, cookies: Record<string, string> = manager.cookies) =>
    OpportunityStallTrendResponseSchema.parse(await ok('stall-trend', query, cookies));
  const outcomes = async (query: Record<string, string | undefined>, cookies: Record<string, string> = manager.cookies) =>
    OpportunityStallOutcomesResponseSchema.parse(await ok('stall-outcomes', query, cookies)).data;

  const EMPTY: OpportunityStallBucket = { count: 0, values: [] };
  const rowOf = <T extends { key: { id: string | null } }>(rows: readonly T[], key: string | null): T | undefined =>
    rows.find((row) => row.key.id === key);

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    orgA = await seedCrmOrganization(h.em(), 'stall-analytics A');
    orgB = await seedCrmOrganization(h.em(), 'stall-analytics B');
    orgMerged = await seedCrmOrganization(h.em(), 'stall-analytics merged');
    manager = await seedCrmSalesRep(h.em(), [orgA], ['crm:read', 'crm:analytics']);
    governorOfB = await seedCrmSalesRep(h.em(), [orgB], ['crm:read', 'crm:analytics']);
    r1 = await seedCrmAdmin(h.em(), 'stall-r1', ['crm:read']);
    r2 = await seedCrmAdmin(h.em(), 'stall-r2', ['crm:read']);
    undo.push(manager.undo, governorOfB.undo, r1.undo, r2.undo);
    const R1 = r1.adminUserId;
    const R2 = r2.adminUserId;

    await setStatus('proposal', { stallThresholdDays: 7, winProbability: 40 });
    await setStatus('qualified', { stallThresholdDays: 3 });

    // Stalled now.
    await seed('S1', {
      manualValue: '1000.00',
      assignedAdminUserId: R1,
      statuses: [['new', ago(20)], ['qualified', ago(15)], ['proposal', ago(10)]],
    });
    await seed('S2', {
      currency: 'EUR',
      manualValue: '500.00',
      assignedAdminUserId: R2,
      statuses: [['new', ago(20)], ['qualified', ago(15)], ['proposal', ago(8)]],
    });
    await seed('S3', { manualValue: '2000.00', statuses: [['new', ago(20)], ['qualified', ago(5)]] });
    await seed('S4', {
      manualValue: '300.00',
      assignedAdminUserId: R1,
      statuses: [['new', ago(60)], ['qualified', ago(50)], ['proposal', ago(40)], ['negotiation', ago(30)]],
    });
    await seed('S5', {
      manualValue: null,
      assignedAdminUserId: R1,
      statuses: [['new', ago(20)], ['qualified', ago(15)], ['proposal', ago(9)]],
    });
    await seed('S6', {
      organizationId: orgB,
      manualValue: '50000.00',
      assignedAdminUserId: R1,
      statuses: [['new', ago(20)], ['qualified', ago(15)], ['proposal', ago(10)]],
    });
    await seed('S7', {
      manualValue: '700.00',
      assignedAdminUserId: R1,
      statuses: [['new', ago(20)], ['qualified', ago(15)], ['proposal', ago(2)]],
    });
    await seed('S8', {
      manualValue: '900.00',
      assignedAdminUserId: R1,
      statuses: [['new', ago(40)], ['proposal', ago(30)], ['won', ago(20)]],
      closedKind: 'won',
    });
    await sql(`update "crm_opportunities" set "expected_close_date" = '2001-01-01' where "id" = any(?::uuid[])`, [
      `{${[id['S2'], id['S4'], id['S8']].join(',')}}`,
    ]);
    await sql(`update "crm_opportunities" set "source" = 'order' where "id" = ?`, [id['S2']]);

    // Facts.
    await seed('T1', {
      manualValue: '1500.00',
      assignedAdminUserId: R2,
      statuses: [
        ['new', '2025-10-01T08:00:00Z'],
        ['proposal', '2025-11-01T08:00:00Z'],
        ['negotiation', '2025-11-25T08:00:00Z'],
        ['proposal', '2025-11-26T08:00:00Z'],
        ['negotiation', '2025-12-10T08:00:00Z'],
        ['proposal', '2025-12-11T08:00:00Z'],
        ['won', '2025-12-28T08:00:00Z'],
      ],
      closedKind: 'won',
    });
    await seed('T2', {
      organizationId: orgMerged,
      currency: 'EUR',
      manualValue: '200.00',
      assignedAdminUserId: R2,
      statuses: [['new', '2025-11-01T08:00:00Z'], ['qualified', '2025-11-02T08:00:00Z'], ['lost', '2025-12-20T08:00:00Z']],
      closedKind: 'lost',
    });
    await seed('T3', {
      manualValue: '500.00',
      assignedAdminUserId: R1,
      statuses: [['new', '2025-11-01T08:00:00Z'], ['negotiation', '2025-11-20T08:00:00Z']],
    });
    await seed('T4', {
      organizationId: orgB,
      manualValue: '9000.00',
      assignedAdminUserId: R1,
      statuses: [['new', '2025-11-01T08:00:00Z'], ['negotiation', '2025-11-20T08:00:00Z']],
    });
    await seed('T5', {
      manualValue: '400.00',
      assignedAdminUserId: R2,
      statuses: [['new', '2025-11-01T08:00:00Z'], ['qualified', '2025-12-01T08:00:00Z'], ['negotiation', '2025-12-18T08:00:00Z']],
    });
    await seed('T6', {
      manualValue: '100.00',
      assignedAdminUserId: R1,
      statuses: [['new', '2025-11-01T08:00:00Z'], ['proposal', '2025-12-01T08:00:00Z'], ['lost', '2025-12-24T08:00:00Z']],
      closedKind: 'closed',
    });
    // The merge moved T2 to the survivor; a fact carries no Organization of its own.
    await sql(`update "crm_opportunities" set "organization_id" = ? where "id" = ?`, [orgA, id['T2']]);

    const crossed = { origin: 'crossed' as const };
    await fact({ opportunity: 'T1', historyIndex: 1, recordedAt: '2025-11-20T08:00:00Z', ...crossed, statusCode: 'proposal', assignee: R1, currency: 'PLN', value: '800.00', probability: 40 });
    await fact({ opportunity: 'T1', historyIndex: 3, recordedAt: '2025-12-05T10:00:00Z', ...crossed, statusCode: 'proposal', assignee: R1, currency: 'PLN', value: '1000.00', probability: 40 });
    await fact({ opportunity: 'T1', historyIndex: 5, recordedAt: '2025-12-20T09:00:00Z', ...crossed, statusCode: 'proposal', assignee: R1, currency: 'PLN', value: '1500.00', probability: 40 });
    await fact({ opportunity: 'T2', historyIndex: 1, recordedAt: '2025-12-05T12:00:00Z', origin: 'baseline', statusCode: 'qualified', assignee: R2, currency: 'EUR', value: '200.00', probability: null });
    await fact({ opportunity: 'T3', historyIndex: 1, recordedAt: '2025-12-10T23:30:00Z', origin: 'late', statusCode: 'negotiation', assignee: R1, currency: 'PLN', value: '500.00', probability: 50 });
    await fact({ opportunity: 'T5', historyIndex: 1, recordedAt: '2025-12-15T09:00:00Z', ...crossed, statusCode: 'qualified', assignee: R2, currency: 'PLN', value: '400.00', probability: null });
    await fact({ opportunity: 'T6', historyIndex: 1, recordedAt: '2025-12-16T09:00:00Z', ...crossed, statusCode: 'proposal', assignee: R1, currency: 'PLN', value: '100.00', probability: 40 });
    await fact({ opportunity: 'T4', historyIndex: 1, recordedAt: '2025-12-05T11:00:00Z', ...crossed, statusCode: 'proposal', assignee: R1, currency: 'PLN', value: '9000.00', probability: 40 });
    await fact({ opportunity: 'T4', historyIndex: 0, recordedAt: '2025-11-10T08:00:00Z', origin: 'baseline', statusCode: 'new', assignee: R1, currency: 'PLN', value: '9000.00', probability: null });
  });

  afterAll(async () => {
    await removeAnalyticsOpportunities(h.em(), seeded);
    for (const run of undo) run();
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  describe('stalled now (FR-050, FR-054)', () => {
    it('per status: stalled, overdue and both, each currency apart, weighted only where a probability is set', async () => {
      const data = await stalledNow({});
      expect(data.groupBy).toBe('status');
      expect(data.truncated).toBe(false);
      const proposal = rowOf(data.rows, 'proposal');
      expect(proposal?.key).toEqual({ kind: 'status', id: 'proposal', name: 'Proposal' });
      // S1, S2 and S5 — S5 has no value and adds nothing to its currency's total.
      expect(proposal?.stalled).toEqual({
        count: 3,
        values: [
          { currency: 'EUR', total: '500.00', weighted: '200.00', unweightedCount: 0 },
          { currency: 'PLN', total: '1000.00', weighted: '400.00', unweightedCount: 0 },
        ],
      });
      expect(proposal?.overdue).toEqual({
        count: 1,
        values: [{ currency: 'EUR', total: '500.00', weighted: '200.00', unweightedCount: 0 }],
      });
      expect(proposal?.both).toEqual({ count: 1 });
      // No probability on `qualified`: the weighted figure is absent, not 0, and says how many.
      expect(rowOf(data.rows, 'qualified')?.stalled).toEqual({
        count: 1,
        values: [{ currency: 'PLN', total: '2000.00', weighted: null, unweightedCount: 1 }],
      });
      // Overdue is counted where no threshold is.
      const negotiation = rowOf(data.rows, 'negotiation');
      expect(negotiation?.stalled).toEqual(EMPTY);
      expect(negotiation?.overdue).toEqual({
        count: 1,
        values: [{ currency: 'PLN', total: '300.00', weighted: null, unweightedCount: 1 }],
      });
      // A status holding nothing stalled or overdue is no row; S7 is fresh, S8 is won.
      expect(data.rows.map((row) => row.key.id).sort()).toEqual(['negotiation', 'proposal', 'qualified']);
      expect(data.totals).toEqual({
        stalled: {
          count: 4,
          values: [
            { currency: 'EUR', total: '500.00', weighted: '200.00', unweightedCount: 0 },
            { currency: 'PLN', total: '3000.00', weighted: '400.00', unweightedCount: 1 },
          ],
        },
        overdue: {
          count: 2,
          values: [
            { currency: 'EUR', total: '500.00', weighted: '200.00', unweightedCount: 0 },
            { currency: 'PLN', total: '300.00', weighted: null, unweightedCount: 1 },
          ],
        },
        both: { count: 1 },
      });
    });

    it('agrees with the list\'s stalled filter and the board\'s column counts (SC-002)', async () => {
      const data = await stalledNow({});
      const read = async (path: string) => {
        const response = await h.app.inject({ method: 'GET', url: `${CRM_API}${path}`, cookies: manager.cookies });
        expect(response.statusCode, response.body).toBe(200);
        return response.json() as unknown;
      };
      const listed = OpportunityListResponseSchema.parse(await read('/opportunities?stalled=true&limit=100')).data;
      expect(listed.map((row) => row.id).sort()).toEqual([id['S1'], id['S2'], id['S3'], id['S5']].sort());
      expect(data.totals.stalled.count).toBe(listed.length);
      const overdue = OpportunityListResponseSchema.parse(await read('/opportunities?overdue=true&limit=100')).data;
      expect(data.totals.overdue.count).toBe(overdue.length);
      const board = OpportunityBoardResponseSchema.parse(await read('/board')).data;
      for (const column of board.columns) {
        if (column.stalledCount === undefined) continue;
        expect(column.stalledCount, column.status.code).toBe(rowOf(data.rows, column.status.code)?.stalled.count ?? 0);
      }
    });

    it('per representative (the current assignee), with the unassigned as a row of their own', async () => {
      const data = await stalledNow({ groupBy: 'assignee' });
      const first = rowOf(data.rows, r1.adminUserId);
      expect(first?.key).toMatchObject({ kind: 'assignee', name: expect.stringContaining('stall-r1') });
      expect(first?.stalled.count).toBe(2);
      expect(first?.overdue.count).toBe(1);
      expect(first?.both.count).toBe(0);
      expect(rowOf(data.rows, r2.adminUserId)).toMatchObject({ stalled: { count: 1 }, overdue: { count: 1 }, both: { count: 1 } });
      expect(rowOf(data.rows, null)).toMatchObject({
        key: { kind: 'assignee', id: null, name: '' },
        stalled: { count: 1, values: [{ currency: 'PLN', total: '2000.00' }] },
      });
    });

    it('per source and per organization', async () => {
      const bySource = await stalledNow({ groupBy: 'source' });
      expect(rowOf(bySource.rows, 'manual')).toMatchObject({ key: { kind: 'source', name: '' }, stalled: { count: 3 }, overdue: { count: 1 } });
      expect(rowOf(bySource.rows, 'order')).toMatchObject({ stalled: { count: 1 }, overdue: { count: 1 }, both: { count: 1 } });

      const [named] = await sql<Array<{ name: string }>>(`select "name" from "organizations" where "id" = ?`, [orgA]);
      const byOrganization = await stalledNow({ groupBy: 'organization' });
      expect(byOrganization.rows).toHaveLength(1);
      expect(byOrganization.rows[0]).toMatchObject({
        key: { kind: 'organization', id: orgA, name: named!.name },
        stalled: { count: 4 },
        overdue: { count: 2 },
      });
      expect(byOrganization.truncated).toBe(false);
    });

    it('narrows to a representative and to a Sales Channel', async () => {
      const mine = await stalledNow({ assignedAdminUserId: r1.adminUserId });
      expect(mine.totals.stalled.count).toBe(2);
      expect(mine.totals.overdue.count).toBe(1);
      const none = await stalledNow({ salesChannelId: '00000000-0000-4000-8000-00000000beef' });
      expect(none.rows).toEqual([]);
      expect(none.totals).toEqual({ stalled: EMPTY, overdue: EMPTY, both: { count: 0 } });
    });

    it('uses today\'s values and probabilities', async () => {
      await sql(`update "crm_opportunities" set "manual_value" = '1100.00' where "id" = ?`, [id['S1']]);
      await setStatus('proposal', { winProbability: 50 });
      try {
        const proposal = rowOf((await stalledNow({})).rows, 'proposal');
        expect(proposal?.stalled.values).toContainEqual({ currency: 'PLN', total: '1100.00', weighted: '550.00', unweightedCount: 0 });
      } finally {
        await sql(`update "crm_opportunities" set "manual_value" = '1000.00' where "id" = ?`, [id['S1']]);
        await setStatus('proposal', { winProbability: 40 });
      }
    });
  });

  describe('stalls over time (FR-051, FR-057)', () => {
    it('per day of the range, crossed apart from silent, at the values recorded', async () => {
      const { data, timeZone } = await trend(DECEMBER);
      expect(timeZone).toBe('UTC');
      expect(data.bucket).toBe('day');
      // T1's November fact is outside the range, and the earliest the manager may see.
      expect(data.firstRecordedAt).toBe('2025-11-20T08:00:00.000Z');
      expect(data.rows).toEqual([
        {
          period: '2025-12-05',
          crossed: { count: 1, values: [{ currency: 'PLN', total: '1000.00', weighted: '400.00', unweightedCount: 0 }] },
          silent: { count: 1, values: [{ currency: 'EUR', total: '200.00', weighted: null, unweightedCount: 1 }] },
        },
        {
          period: '2025-12-10',
          crossed: EMPTY,
          silent: { count: 1, values: [{ currency: 'PLN', total: '500.00', weighted: '250.00', unweightedCount: 0 }] },
        },
        {
          period: '2025-12-15',
          crossed: { count: 1, values: [{ currency: 'PLN', total: '400.00', weighted: null, unweightedCount: 1 }] },
          silent: EMPTY,
        },
        {
          period: '2025-12-16',
          crossed: { count: 1, values: [{ currency: 'PLN', total: '100.00', weighted: '40.00', unweightedCount: 0 }] },
          silent: EMPTY,
        },
        {
          period: '2025-12-20',
          crossed: { count: 1, values: [{ currency: 'PLN', total: '1500.00', weighted: '600.00', unweightedCount: 0 }] },
          silent: EMPTY,
        },
      ]);
    });

    it('per month for a longer range', async () => {
      const { data } = await trend({ from: '2025-07-01', to: '2025-12-31' });
      expect(data.bucket).toBe('month');
      expect(data.rows.map((row) => [row.period, row.crossed.count, row.silent.count])).toEqual([
        ['2025-11', 1, 0],
        ['2025-12', 4, 2],
      ]);
      expect(data.rows[1]?.crossed.values).toEqual([
        { currency: 'PLN', total: '3000.00', weighted: '1040.00', unweightedCount: 1 },
      ]);
    });

    it('counts days in the reporting time zone: 23:30 UTC is the next day in Europe/Warsaw', async () => {
      await setZone('Europe/Warsaw');
      try {
        const { data, timeZone } = await trend(DECEMBER);
        expect(timeZone).toBe('Europe/Warsaw');
        expect(data.rows.map((row) => row.period)).toContain('2025-12-11');
        expect(data.rows.map((row) => row.period)).not.toContain('2025-12-10');
      } finally {
        await setZone('UTC');
      }
    });

    it('narrows to the representative recorded with the fact', async () => {
      const { data } = await trend({ ...DECEMBER, assignedAdminUserId: r2.adminUserId });
      // T5 and T1 are assigned to R2 now; only F2 and F7 were recorded as R2's.
      expect(data.rows.map((row) => row.period)).toEqual(['2025-12-05', '2025-12-15']);
      expect(data.rows[0]?.crossed).toEqual(EMPTY);
    });

    it('says nothing was recorded before the first fact', async () => {
      const { data } = await trend({ from: '2025-01-01', to: '2025-01-31' });
      expect(data.rows).toEqual([]);
      expect(data.firstRecordedAt).toBe('2025-11-20T08:00:00.000Z');
    });
  });

  describe('after stalling (FR-052)', () => {
    it('each Opportunity once, by its first fact in the range, with its outcome now and its value then', async () => {
      const data = await outcomes(DECEMBER);
      expect(data.groupBy).toBe('status');
      const proposal = rowOf(data.rows, 'proposal');
      expect(proposal?.key).toEqual({ kind: 'status', id: 'proposal', name: 'Proposal' });
      // T1 by F1 (not F6, not F5), and T6 closed with no outcome.
      expect(proposal?.won).toEqual({
        count: 1,
        values: [{ currency: 'PLN', total: '1000.00', weighted: '400.00', unweightedCount: 0 }],
      });
      expect(proposal?.closed).toEqual({
        count: 1,
        values: [{ currency: 'PLN', total: '100.00', weighted: '40.00', unweightedCount: 0 }],
      });
      const qualified = rowOf(data.rows, 'qualified');
      expect(qualified?.lost).toEqual({
        count: 1,
        values: [{ currency: 'EUR', total: '200.00', weighted: null, unweightedCount: 1 }],
      });
      expect(qualified?.movedOn).toEqual({
        count: 1,
        values: [{ currency: 'PLN', total: '400.00', weighted: null, unweightedCount: 1 }],
      });
      expect(rowOf(data.rows, 'negotiation')?.stillStalled).toEqual({
        count: 1,
        values: [{ currency: 'PLN', total: '500.00', weighted: '250.00', unweightedCount: 0 }],
      });
      const count = (totals: OpportunityStallOutcomes['totals']) =>
        Object.fromEntries(Object.entries(totals).map(([outcome, bucket]) => [outcome, bucket.count]));
      expect(count(data.totals)).toEqual({ won: 1, lost: 1, closed: 1, movedOn: 1, stillStalled: 1 });
    });

    it('per representative as recorded when it stalled, and per Organization as it is now', async () => {
      const byAssignee = await outcomes({ ...DECEMBER, groupBy: 'assignee' });
      // T1 is R2's now; it stalled as R1's.
      expect(rowOf(byAssignee.rows, r1.adminUserId)).toMatchObject({
        won: { count: 1 },
        closed: { count: 1 },
        stillStalled: { count: 1 },
        lost: EMPTY,
      });
      expect(rowOf(byAssignee.rows, r2.adminUserId)).toMatchObject({ won: EMPTY, lost: { count: 1 }, movedOn: { count: 1 } });

      const byOrganization = await outcomes({ ...DECEMBER, groupBy: 'organization' });
      expect(byOrganization.rows.map((row) => row.key.id)).toEqual([orgA]);
      expect(rowOf(byOrganization.rows, orgA)?.lost.count).toBe(1);

      const bySource = await outcomes({ ...DECEMBER, groupBy: 'source' });
      expect(bySource.rows.map((row) => row.key.id)).toEqual(['manual']);
    });
  });

  describe('a threshold changed afterwards changes no past figure (SC-003)', () => {
    it('leaves the trend and the outcomes as they were', async () => {
      const before = [await trend(DECEMBER), await outcomes(DECEMBER)];
      await setStatus('proposal', { stallThresholdDays: 30, winProbability: 90 });
      await sql(`update "crm_opportunities" set "manual_value" = '99999.00' where "id" = any(?::uuid[])`, [
        `{${[id['T1'], id['T3']].join(',')}}`,
      ]);
      try {
        expect([await trend(DECEMBER), await outcomes(DECEMBER)]).toEqual(before);
      } finally {
        await setStatus('proposal', { stallThresholdDays: 7, winProbability: 40 });
      }
    });
  });

  describe('visibility (FR-055)', () => {
    it('the platform administrator sees B too — the positive control', async () => {
      const now: OpportunityStalledNow = await stalledNow({}, CRM_ADMIN);
      expect(rowOf(now.rows, 'proposal')?.stalled.count).toBe(4);
      expect(rowOf(now.rows, 'proposal')?.stalled.values).toContainEqual({
        currency: 'PLN',
        total: '51000.00',
        weighted: '20400.00',
        unweightedCount: 0,
      });
      const { data } = await trend(DECEMBER, CRM_ADMIN);
      expect(data.rows.find((row) => row.period === '2025-12-05')?.crossed.count).toBe(2);
      const after = await outcomes(DECEMBER, CRM_ADMIN);
      expect(after.totals.stillStalled.count).toBe(2);
      const byOrganization = await outcomes({ ...DECEMBER, groupBy: 'organization' }, CRM_ADMIN);
      expect(byOrganization.rows.map((row) => row.key.id).sort()).toEqual([orgA, orgB].sort());
    });

    it('the earliest recorded stall is the earliest the reader may see (FR-057)', async () => {
      const january = { from: '2025-01-01', to: '2025-01-31' };
      expect((await trend(january)).data.firstRecordedAt).toBe('2025-11-20T08:00:00.000Z');
      expect((await trend(january, CRM_ADMIN)).data.firstRecordedAt).toBe('2025-11-10T08:00:00.000Z');
      expect((await trend(january, governorOfB.cookies)).data.firstRecordedAt).toBe('2025-11-10T08:00:00.000Z');
    });

    it('an administrator confined to B gets figures over B only, nothing of A', async () => {
      // The sales-representative role is the platform's one confinement of an administrator
      // (`organizations`' `adminTenantScopePort`); this one reaches B, which they govern.
      const now: OpportunityStalledNow = await stalledNow({ groupBy: 'organization' }, governorOfB.cookies);
      expect(now.rows.map((row) => row.key.id)).toContain(orgB);
      expect(now.rows.map((row) => row.key.id)).not.toContain(orgA);
      expect(rowOf(now.rows, orgB)?.stalled.values).toContainEqual({
        currency: 'PLN',
        total: '50000.00',
        weighted: '20000.00',
        unweightedCount: 0,
      });
      const { data } = await trend(DECEMBER, governorOfB.cookies);
      expect(data.rows.map((row) => [row.period, row.crossed.count, row.silent.count])).toEqual([['2025-12-05', 1, 0]]);
      expect(data.rows[0]?.crossed.values).toEqual([{ currency: 'PLN', total: '9000.00', weighted: '3600.00', unweightedCount: 0 }]);
      const after = await outcomes({ ...DECEMBER, groupBy: 'organization' }, governorOfB.cookies);
      expect(after.rows.map((row) => row.key.id)).toEqual([orgB]);
      expect(rowOf(after.rows, orgB)?.stillStalled.count).toBe(1);
      for (const [figure, query] of [
        ['stalled-now', { groupBy: 'organization' }],
        ['stall-trend', DECEMBER],
        ['stall-outcomes', { ...DECEMBER, groupBy: 'organization' }],
      ] as const) {
        const response = await getCrmAnalytics(h, figure, query, governorOfB.cookies);
        expect(response.body, figure).not.toContain(orgA);
      }
    });

    it('a confined manager gets nothing of B in any figure', async () => {
      for (const [figure, query] of [
        ['stalled-now', {}],
        ['stalled-now', { groupBy: 'organization' }],
        ['stall-trend', DECEMBER],
        ['stall-outcomes', { ...DECEMBER, groupBy: 'organization' }],
      ] as const) {
        const response = await getCrmAnalytics(h, figure, query, manager.cookies);
        expect(response.statusCode, response.body).toBe(200);
        expect(response.body, figure).not.toContain(orgB);
        expect(response.body, figure).not.toContain('50000.00');
        expect(response.body, figure).not.toContain('9000.00');
      }
    });
  });
});
