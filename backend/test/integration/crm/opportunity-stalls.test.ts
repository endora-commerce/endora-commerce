import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  OpportunityBoardResponseSchema,
  OpportunityListResponseSchema,
  type OpportunitySummary,
} from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { AdminNotification } from '../../helpers/package-entities.js';
import {
  CRM_ADMIN,
  CRM_API,
  createCrmOpportunity,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  seedCrmOrganization,
  seedCrmSalesRep,
  setCrmSetting,
  transitionCrmOpportunity,
} from '../../helpers/seed-crm.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import type {
  OpportunityStallService,
  OpportunityStallSweepSummary,
} from '../../../../packages/modules/crm/src/backend/services/opportunity-stall-service.js';

/**
 * Stalled opportunities (`specs/224-crm-stalled-opportunities/`): the definition over real rows,
 * the marks and filters the list and the board carry, the date filters in the reporting time
 * zone, and the stall job's facts and bell entries.
 *
 * Every fixture is an Opportunity created through the API and moved to `proposal` (open, idle
 * threshold seven days, set long ago), whose current stay is then dated back by SQL — the stay's
 * start is the one thing a test cannot wait for. Reads are narrowed to this file's own
 * representative, and the sweep — which is platform-wide — is judged per Opportunity.
 */
describe('crm — stalled opportunities (feature 224)', () => {
  let h: BackendServerHandle;
  let organization: string;
  let rep: { adminUserId: string; cookies: { b2b_session: string }; undo: () => void };
  const undo: Array<() => void> = [];

  const DAY = 24 * 60 * 60 * 1000;
  const HOUR = 60 * 60 * 1000;
  const THRESHOLD = 7;

  const sql = <T = unknown>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;

  const composed = () => h.container.resolve('crmOpportunityStallService') as OpportunityStallService;
  const sweep = (now: Date = new Date()): Promise<OpportunityStallSweepSummary> =>
    enterSystemScope('test: crm stalled opportunities', () => composed().sweep(now));

  /** Put the current stay of `id` at `enteredAt`, every earlier history row an hour before it. */
  const enteredAt = async (id: string, at: Date) => {
    const [latest] = await sql<Array<{ id: string }>>(
      `select "id" from "crm_opportunity_status_history" where "opportunity_id" = ? order by "changed_at" desc, "id" desc limit 1`,
      [id],
    );
    await sql(`update "crm_opportunity_status_history" set "changed_at" = ? where "opportunity_id" = ? and "id" <> ?`, [
      new Date(at.getTime() - HOUR),
      id,
      latest!.id,
    ]);
    await sql(`update "crm_opportunity_status_history" set "changed_at" = ? where "id" = ?`, [at, latest!.id]);
  };

  /** An Opportunity in `proposal` since `since`, assigned as asked (absent: this file's representative). */
  const inProposal = async (
    since: Date,
    options: { assignee?: string | null; organizationId?: string; expectedCloseDate?: string; title?: string } = {},
  ) => {
    const created = await createCrmOpportunity(h, {
      title: options.title ?? `Stall ${randomUUID().slice(0, 6)}`,
      organizationId: options.organizationId ?? organization,
      assignedAdminUserId: options.assignee === undefined ? rep.adminUserId : options.assignee,
      ...(options.expectedCloseDate ? { expectedCloseDate: options.expectedCloseDate } : {}),
    });
    for (const to of ['qualified', 'proposal']) {
      const moved = await transitionCrmOpportunity(h, created.id, to);
      expect(moved.statusCode, moved.body).toBe(200);
    }
    await enteredAt(created.id, since);
    return created;
  };

  const factsOf = (id: string) =>
    sql<Array<{ origin: string; alert_state: string; alert_admin_user_id: string | null; threshold_days: number; win_probability: number | null }>>(
      `select "origin", "alert_state", "alert_admin_user_id", "threshold_days", "win_probability"
         from "crm_opportunity_stalls" where "opportunity_id" = ?`,
      [id],
    );
  const bellFor = (filter: { subjectId: string; kind?: string }) =>
    h.em().fork().find(AdminNotification, filter, { filters: false, orderBy: { createdAt: 'asc' } });

  const list = async (query: Record<string, string>) => {
    const response = await h.app.inject({
      method: 'GET',
      url: `${CRM_API}/opportunities?${new URLSearchParams({ assignedAdminUserId: rep.adminUserId, limit: '100', ...query })}`,
      cookies: CRM_ADMIN,
    });
    expect(response.statusCode, response.body).toBe(200);
    return OpportunityListResponseSchema.parse(response.json()).data;
  };
  const board = async (query: Record<string, string>) => {
    const response = await h.app.inject({
      method: 'GET',
      url: `${CRM_API}/board?${new URLSearchParams({ assignedAdminUserId: rep.adminUserId, ...query })}`,
      cookies: CRM_ADMIN,
    });
    expect(response.statusCode, response.body).toBe(200);
    return OpportunityBoardResponseSchema.parse(response.json()).data;
  };
  const ids = (rows: OpportunitySummary[]) => rows.map((row) => row.id).sort();

  const setThreshold = async (code: string, payload: Record<string, unknown>) => {
    const response = await h.app.inject({ method: 'PATCH', url: `${CRM_API}/statuses/${code}`, cookies: CRM_ADMIN, payload });
    expect(response.statusCode, response.body).toBe(200);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    organization = await seedCrmOrganization(h.em(), 'stalls');
    rep = await seedCrmSalesRep(h.em(), [organization], ['crm:read', 'crm:write']);
    undo.push(rep.undo);
    await setThreshold('proposal', { stallThresholdDays: THRESHOLD, winProbability: 40 });
    // The threshold has stood long before any fixture's stay: nothing here is a baseline unless a case says so.
    await sql(`update "crm_opportunity_statuses" set "stall_threshold_set_at" = '2000-01-01T00:00:00Z' where "code" = 'proposal'`);
  });

  afterAll(async () => {
    for (const run of undo) run();
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  describe('marks and filters, from the one definition (FR-030 – FR-034)', () => {
    let stalled: { id: string };
    let fresh: { id: string };
    let overdue: { id: string };

    beforeAll(async () => {
      stalled = await inProposal(new Date(Date.now() - 10 * DAY));
      fresh = await inProposal(new Date(Date.now() - 2 * DAY));
      overdue = await inProposal(new Date(Date.now() - 2 * DAY), { expectedCloseDate: '2001-01-01' });
    });

    it('marks a stalled summary with its stay, threshold and the moment it stalled; a fresh one carries none', async () => {
      const rows = await list({});
      const byId = new Map(rows.map((row) => [row.id, row]));
      const mark = byId.get(stalled.id)?.stall;
      expect(mark).toMatchObject({ thresholdDays: THRESHOLD });
      expect(Date.parse(mark!.stalledSince) - Date.parse(mark!.enteredAt)).toBe(THRESHOLD * DAY);
      expect(byId.get(fresh.id)?.stall).toBeUndefined();
      expect(byId.get(overdue.id)?.overdue).toBe(true);
      expect(byId.get(fresh.id)?.overdue).toBeUndefined();
    });

    it('the list and the board filter alike, and the column counts what is stalled under the filters', async () => {
      expect(ids(await list({ stalled: 'true' }))).toEqual([stalled.id]);
      expect(ids(await list({ stalled: 'false' }))).toEqual([fresh.id, overdue.id].sort());
      expect(ids(await list({ overdue: 'true' }))).toEqual([overdue.id]);

      const filtered = await board({ stalled: 'true' });
      expect(filtered.columns.flatMap((column) => column.items.map((item) => item.id))).toEqual([stalled.id]);
      expect(filtered.columns.find((column) => column.status.code === 'proposal')).toMatchObject({ count: 1, stalledCount: 1 });
      const others = await board({ stalled: 'false' });
      expect(others.columns.find((column) => column.status.code === 'proposal')).toMatchObject({ count: 2, stalledCount: 0 });
      const whole = await board({});
      const proposal = whole.columns.find((column) => column.status.code === 'proposal');
      expect(proposal?.stalledCount).toBe(1);
      // A status without a threshold says nothing about stalling.
      expect(whole.columns.find((column) => column.status.code === 'new')).not.toHaveProperty('stalledCount');
    });

    it('the boundary, a status without a threshold, and a history row that disagrees with the status (FR-001 – FR-004)', async () => {
      const justBefore = await inProposal(new Date(Date.now() - THRESHOLD * DAY + HOUR));
      const justAfter = await inProposal(new Date(Date.now() - THRESHOLD * DAY - 60_000));
      const noThreshold = await createCrmOpportunity(h, { organizationId: organization, assignedAdminUserId: rep.adminUserId });
      expect((await transitionCrmOpportunity(h, noThreshold.id, 'qualified')).statusCode).toBe(200);
      await enteredAt(noThreshold.id, new Date(Date.now() - 300 * DAY));
      const mismatched = await inProposal(new Date(Date.now() - 30 * DAY));
      await sql(
        `insert into "crm_opportunity_status_history" ("id", "opportunity_id", "from_status_code", "to_status_code", "changed_at", "cause")
         values (gen_random_uuid(), ?, 'proposal', 'negotiation', ?, 'system')`,
        [mismatched.id, new Date(Date.now() - 20 * DAY)],
      );
      try {
        const marked = ids(await list({ stalled: 'true' }));
        expect(marked).toContain(justAfter.id);
        expect(marked).not.toContain(justBefore.id);
        expect(marked).not.toContain(noThreshold.id);
        expect(marked).not.toContain(mismatched.id);
        // The detail carries the same mark as the summary.
        const detail = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${justAfter.id}`, cookies: CRM_ADMIN });
        expect((detail.json() as { data: OpportunitySummary }).data.stall).toMatchObject({ thresholdDays: THRESHOLD });
      } finally {
        await sql(`delete from "crm_opportunities" where "id" = any(?::uuid[])`, [
          `{${[justBefore.id, justAfter.id, noThreshold.id, mismatched.id].join(',')}}`,
        ]);
      }
    });

    it('a confined representative\'s counts cover their organizations only, and agree with their list (FR-033)', async () => {
      const elsewhere = await seedCrmOrganization(h.em(), 'stalls-elsewhere');
      const foreign = await inProposal(new Date(Date.now() - 10 * DAY), { organizationId: elsewhere, assignee: null });
      try {
        const asRep = async (path: string) => {
          const response = await h.app.inject({ method: 'GET', url: `${CRM_API}${path}`, cookies: rep.cookies });
          expect(response.statusCode, response.body).toBe(200);
          return response.json() as unknown;
        };
        const listed = OpportunityListResponseSchema.parse(await asRep('/opportunities?stalled=true&limit=100')).data;
        expect(ids(listed)).not.toContain(foreign.id);
        const column = OpportunityBoardResponseSchema.parse(await asRep('/board')).data.columns.find(
          (entry) => entry.status.code === 'proposal',
        );
        expect(column?.stalledCount).toBe(listed.filter((row) => row.status.code === 'proposal').length);
        expect(ids(await list({ stalled: 'true' }))).not.toContain(foreign.id);
      } finally {
        await sql(`delete from "crm_opportunities" where "id" = ?`, [foreign.id]);
      }
    });

    it('a closed status is never stalled nor overdue (FR-012)', async () => {
      const closed = await inProposal(new Date(Date.now() - 30 * DAY), { expectedCloseDate: '2001-01-01' });
      const won = await transitionCrmOpportunity(h, closed.id, 'won');
      expect(won.statusCode, won.body).toBe(200);
      await enteredAt(closed.id, new Date(Date.now() - 30 * DAY));
      const row = (await list({})).find((entry) => entry.id === closed.id);
      expect(row?.stall).toBeUndefined();
      expect(row?.overdue).toBeUndefined();
      expect(ids(await list({ stalled: 'true' }))).not.toContain(closed.id);
    });

    it('in quote-led mode, an opportunity whose quote ended without moving it is not stalled; off, it is (OQ-7)', async () => {
      const ledOut = await inProposal(new Date(Date.now() - 10 * DAY));
      await sql(
        `insert into "crm_quote_trigger_outcomes"
           ("opportunity_id", "quote_request_id", "trigger_code", "target_status_code", "outcome", "detail", "occurred_at")
         values (?, gen_random_uuid(), 'rejected', null, 'unmapped', null, now())`,
        [ledOut.id],
      );
      expect(ids(await list({ stalled: 'true' }))).toContain(ledOut.id);
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
      try {
        const rows = await list({});
        expect(rows.find((row) => row.id === ledOut.id)?.stall).toBeUndefined();
        expect(ids(await list({ stalled: 'true' }))).not.toContain(ledOut.id);
        expect(ids(await list({ stalled: 'true' }))).toContain(stalled.id);
        const proposal = (await board({})).columns.find((column) => column.status.code === 'proposal');
        expect(proposal?.stalledCount).toBe(1);
      } finally {
        await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
        await sql(`delete from "crm_opportunities" where "id" = ?`, [ledOut.id]);
      }
    });
  });

  describe('the date filters count days in the reporting time zone (FR-035)', () => {
    const setZone = (value: unknown) =>
      h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/settings/analytics.reporting_time_zone/value',
        cookies: CRM_ADMIN,
        payload: { scope: 'all', value },
      });

    it('both edges of midnight in Europe/Warsaw, on the list and the board', async () => {
      // 2005-01-01 00:30 in Warsaw, and 2004-12-31 23:30 in Warsaw (UTC+1 in winter).
      const after = await inProposal(new Date(Date.now() - DAY));
      const before = await inProposal(new Date(Date.now() - DAY));
      await sql(`update "crm_opportunities" set "created_at" = '2004-12-31T23:30:00Z' where "id" = ?`, [after.id]);
      await sql(`update "crm_opportunities" set "created_at" = '2004-12-31T22:30:00Z' where "id" = ?`, [before.id]);
      expect((await setZone('Europe/Warsaw')).statusCode).toBeLessThan(300);
      try {
        expect(ids(await list({ createdFrom: '2005-01-01', createdTo: '2005-01-01' }))).toEqual([after.id]);
        expect(ids(await list({ createdFrom: '2004-12-31', createdTo: '2004-12-31' }))).toEqual([before.id]);
        const january = await board({ createdFrom: '2005-01-01', createdTo: '2005-01-01' });
        expect(january.columns.flatMap((column) => column.items.map((item) => item.id))).toEqual([after.id]);
      } finally {
        await setZone('UTC');
      }
      // In UTC both are on 31 December.
      expect(ids(await list({ createdFrom: '2004-12-31', createdTo: '2004-12-31' }))).toEqual([after.id, before.id].sort());
      await sql(`delete from "crm_opportunities" where "id" = any(?::uuid[])`, [`{${after.id},${before.id}}`]);
    });
  });

  describe('the stall job (FR-020 – FR-028)', () => {
    it('records the fact once with what stood then, and tells the assignee once (US2-1)', async () => {
      const opportunity = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR));
      await sweep();
      await sweep();
      expect(await factsOf(opportunity.id)).toEqual([
        { origin: 'crossed', alert_state: 'bell', alert_admin_user_id: rep.adminUserId, threshold_days: THRESHOLD, win_probability: 40 },
      ]);
      const bell = await bellFor({ subjectId: opportunity.id, kind: 'crm.opportunity.stalled' });
      expect(bell).toHaveLength(1);
      expect(bell[0]).toMatchObject({ targetAdminUserId: rep.adminUserId, subjectType: 'crm_opportunity' });
      expect(bell[0]!.title).toBe(`Opportunity ${opportunity.number} has passed the alert threshold of Proposal (7 d)`);

      // Reassigned during the same stay: nobody is told again (OQ-11).
      const other = await seedCrmSalesRep(h.em(), [organization], ['crm:read', 'crm:write']);
      undo.push(other.undo);
      const assign = await h.app.inject({
        method: 'POST',
        url: `${CRM_API}/opportunities/${opportunity.id}/assign`,
        cookies: CRM_ADMIN,
        payload: { adminUserId: other.adminUserId },
      });
      expect(assign.statusCode, assign.body).toBe(200);
      await sweep();
      const stallEntries = (await bellFor({ subjectId: opportunity.id })).filter((entry) => entry.kind.startsWith('crm.opportunity.stalled'));
      expect(stallEntries).toHaveLength(1);
    });

    it('two passes at once record one fact and write one entry (FR-021)', async () => {
      const opportunity = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR));
      await Promise.all([sweep(), sweep()]);
      expect(await factsOf(opportunity.id)).toHaveLength(1);
      expect(await bellFor({ subjectId: opportunity.id, kind: 'crm.opportunity.stalled' })).toHaveLength(1);
    });

    it('a stay left and re-entered is a new stay: a new fact and a new entry once it passes again (FR-021)', async () => {
      const opportunity = await inProposal(new Date(Date.now() - THRESHOLD * DAY - 3 * HOUR));
      await sweep();
      expect((await transitionCrmOpportunity(h, opportunity.id, 'negotiation')).statusCode).toBe(200);
      await sql(`insert into "crm_opportunity_status_transitions" ("id", "from_status_code", "to_status_code", "created_at")
                 values (gen_random_uuid(), 'negotiation', 'proposal', now()) on conflict do nothing`);
      const back = await transitionCrmOpportunity(h, opportunity.id, 'proposal');
      expect(back.statusCode, back.body).toBe(200);
      await enteredAt(opportunity.id, new Date(Date.now() - THRESHOLD * DAY - HOUR));
      // `enteredAt` also moved the earlier stay; keep them apart in time and in order.
      await sweep();
      const facts = await factsOf(opportunity.id);
      expect(facts.map((fact) => fact.alert_state).sort()).toEqual(['bell', 'bell']);
      expect(await bellFor({ subjectId: opportunity.id, kind: 'crm.opportunity.stalled' })).toHaveLength(2);
    });

    it('the fact keeps what stood when it was recorded; a later threshold change leaves it (FR-021, SC-003)', async () => {
      const opportunity = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR));
      await sweep();
      await setThreshold('proposal', { stallThresholdDays: 20, winProbability: 70 });
      try {
        expect(await factsOf(opportunity.id)).toMatchObject([{ threshold_days: THRESHOLD, win_probability: 40 }]);
        // No longer stalled under 20 days: no mark, the fact stays.
        expect((await list({})).find((row) => row.id === opportunity.id)?.stall).toBeUndefined();
      } finally {
        await setThreshold('proposal', { stallThresholdDays: THRESHOLD, winProbability: 40 });
        await sql(`update "crm_opportunity_statuses" set "stall_threshold_set_at" = '2000-01-01T00:00:00Z' where "code" = 'proposal'`);
      }
    });

    it('a threshold set on a status full of old opportunities marks them all and tells nobody (US3-1)', async () => {
      const old = [];
      for (let index = 0; index < 3; index += 1) {
        const created = await createCrmOpportunity(h, { organizationId: organization, assignedAdminUserId: rep.adminUserId });
        for (const to of ['qualified', 'proposal', 'negotiation']) {
          expect((await transitionCrmOpportunity(h, created.id, to)).statusCode).toBe(200);
        }
        await enteredAt(created.id, new Date(Date.now() - 365 * DAY));
        old.push(created);
      }
      await setThreshold('negotiation', { stallThresholdDays: 14 });
      try {
        await sweep();
        for (const opportunity of old) {
          expect(await factsOf(opportunity.id)).toMatchObject([{ origin: 'baseline', alert_state: 'silent', threshold_days: 14 }]);
          expect(await bellFor({ subjectId: opportunity.id, kind: 'crm.opportunity.stalled' })).toEqual([]);
        }
        const marked = ids(await list({ stalled: 'true', statusCode: 'negotiation' }));
        expect(marked).toEqual(old.map((opportunity) => opportunity.id).sort());
      } finally {
        await setThreshold('negotiation', { stallThresholdDays: null });
      }
    });

    it('records a stay that crossed before the threshold took its value, or more than a day ago, silently (FR-024, FR-025)', async () => {
      const late = await inProposal(new Date(Date.now() - THRESHOLD * DAY - 2 * DAY));
      await sweep();
      expect(await factsOf(late.id)).toMatchObject([{ origin: 'late', alert_state: 'silent' }]);
      const twoHoursLate = await inProposal(new Date(Date.now() - THRESHOLD * DAY - 2 * HOUR));
      await sweep();
      expect(await factsOf(twoHoursLate.id)).toMatchObject([{ origin: 'crossed', alert_state: 'bell' }]);
      expect(await bellFor({ subjectId: late.id, kind: 'crm.opportunity.stalled' })).toEqual([]);

      const baseline = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR));
      await sql(`update "crm_opportunity_statuses" set "stall_threshold_set_at" = now() where "code" = 'proposal'`);
      try {
        await sweep();
      } finally {
        await sql(`update "crm_opportunity_statuses" set "stall_threshold_set_at" = '2000-01-01T00:00:00Z' where "code" = 'proposal'`);
      }
      expect(await factsOf(baseline.id)).toMatchObject([{ origin: 'baseline', alert_state: 'silent' }]);
      expect(await bellFor({ subjectId: baseline.id, kind: 'crm.opportunity.stalled' })).toEqual([]);
    });

    it('with nobody usable assigned, tells the default representative and says so; with none, records no_recipient (OQ-3)', async () => {
      const covered = await seedCrmOrganization(h.em(), 'stalls-default');
      const fallback = await seedCrmSalesRep(h.em(), [covered], ['crm:read']);
      undo.push(fallback.undo);
      const unassigned = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR), {
        organizationId: covered,
        assignee: null,
      });
      const uncovered = await seedCrmOrganization(h.em(), 'stalls-nobody');
      const orphan = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR), {
        organizationId: uncovered,
        assignee: null,
      });

      await sweep();

      expect(await factsOf(unassigned.id)).toMatchObject([{ alert_state: 'bell', alert_admin_user_id: fallback.adminUserId }]);
      const bell = await bellFor({ subjectId: unassigned.id, kind: 'crm.opportunity.stalled_unassigned' });
      expect(bell).toHaveLength(1);
      expect(bell[0]).toMatchObject({ targetAdminUserId: fallback.adminUserId });
      expect(bell[0]!.title).toContain('nobody usable is assigned to it');

      expect(await factsOf(orphan.id)).toMatchObject([{ alert_state: 'no_recipient', alert_admin_user_id: null }]);
      expect((await bellFor({ subjectId: orphan.id })).filter((entry) => entry.kind.startsWith('crm.opportunity.stalled'))).toEqual([]);
    });

    it('a default representative without crm:read is nobody to tell (US2-4)', async () => {
      const covered = await seedCrmOrganization(h.em(), 'stalls-noread');
      const unreading = await seedCrmAdmin(h.em(), 'stalls-noread', ['orders:read']);
      undo.push(unreading.undo);
      await sql(
        `insert into "organization_sales_rep_assignments" ("id", "organization_id", "admin_user_id", "created_at") values (gen_random_uuid(), ?, ?, now())`,
        [covered, unreading.adminUserId],
      );
      const opportunity = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR), { organizationId: covered, assignee: null });
      await sweep();
      expect(await factsOf(opportunity.id)).toMatchObject([{ alert_state: 'no_recipient', alert_admin_user_id: null }]);
    });

    it('an assignee no longer active is passed over for the default representative', async () => {
      const covered = await seedCrmOrganization(h.em(), 'stalls-inactive');
      const fallback = await seedCrmSalesRep(h.em(), [covered], ['crm:read']);
      const gone = await seedCrmSalesRep(h.em(), [covered], ['crm:read']);
      undo.push(fallback.undo, gone.undo);
      const opportunity = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR), {
        organizationId: covered,
        assignee: gone.adminUserId,
      });
      await sql(`update "admin_users" set "status" = 'inactive' where "id" = ?`, [gone.adminUserId]);
      await sweep();
      expect(await factsOf(opportunity.id)).toMatchObject([{ alert_state: 'bell', alert_admin_user_id: fallback.adminUserId }]);
    });

    it('more than five for one person in one pass are one summary leading to the stalled list (FR-026)', async () => {
      const busy = await seedCrmSalesRep(h.em(), [organization], ['crm:read', 'crm:write']);
      undo.push(busy.undo);
      const six = [];
      for (let index = 0; index < 6; index += 1) {
        six.push(await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR), { assignee: busy.adminUserId }));
      }
      await sweep();
      for (const opportunity of six) {
        expect(await factsOf(opportunity.id)).toMatchObject([{ alert_state: 'digest', alert_admin_user_id: busy.adminUserId }]);
        // The creation's assignment entry stays; no stall entry names one Opportunity.
        expect((await bellFor({ subjectId: opportunity.id })).map((entry) => entry.kind)).not.toContain('crm.opportunity.stalled');
      }
      const digest = await bellFor({ subjectId: busy.adminUserId, kind: 'crm.opportunity.stalled_digest' });
      expect(digest).toHaveLength(1);
      expect(digest[0]).toMatchObject({
        targetAdminUserId: busy.adminUserId,
        subjectType: 'crm_opportunity_stall',
        linkPath: '/crm/opportunities/stalled',
        title: '6 opportunities have stalled',
      });
    });

    it('an alert still waiting a day after its crossing is settled as late and never sent (FR-024)', async () => {
      const waiting = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR));
      expect(await enterSystemScope('test: crm stall detect', () => composed().detect(new Date(), false))).toBeGreaterThan(0);
      expect(await factsOf(waiting.id)).toMatchObject([{ origin: 'crossed', alert_state: 'pending' }]);
      // The bell kept failing: the alert has waited since a crossing more than a day ago.
      await sql(
        `update "crm_opportunity_stalls" set "crossed_at" = "crossed_at" - interval '25 hours', "entered_at" = "entered_at" - interval '25 hours' where "opportunity_id" = ?`,
        [waiting.id],
      );
      await enteredAt(waiting.id, new Date(Date.now() - THRESHOLD * DAY - 26 * HOUR));
      const summary = await sweep();
      expect(await factsOf(waiting.id)).toMatchObject([{ origin: 'late', alert_state: 'silent', alert_admin_user_id: null }]);
      expect((await bellFor({ subjectId: waiting.id })).filter((entry) => entry.kind.startsWith('crm.opportunity.stalled'))).toEqual([]);
      expect(summary.lapsed).toBeGreaterThanOrEqual(1);
      // Nothing is left for a later pass to find.
      await sweep();
      expect(await factsOf(waiting.id)).toMatchObject([{ origin: 'late', alert_state: 'silent' }]);
    });

    it('more than five for one person in one pass are one summary leading to the stalled list in quote-led mode too (FR-026)', async () => {
      const busy = await seedCrmSalesRep(h.em(), [organization], ['crm:read', 'crm:write']);
      undo.push(busy.undo);
      for (let index = 0; index < 6; index += 1) {
        await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR), { assignee: busy.adminUserId });
      }
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
      try {
        await sweep();
      } finally {
        await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
      }
      const digest = await bellFor({ subjectId: busy.adminUserId, kind: 'crm.opportunity.stalled_digest' });
      expect(digest).toHaveLength(1);
      expect(digest[0]).toMatchObject({ linkPath: '/crm/opportunities/stalled', title: '6 opportunities have stalled' });
    });

    it('a stay that ended before the pass is never recorded (US2-5)', async () => {
      const moved = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR));
      expect((await transitionCrmOpportunity(h, moved.id, 'negotiation')).statusCode).toBe(200);
      await sweep();
      expect(await factsOf(moved.id)).toEqual([]);
    });

    it('with the bell switched off, records not_present and replays nothing when it is back (FR-028)', async () => {
      const opportunity = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR));
      await withModuleOff('admin_notifications', 'deactivated', () => sweep());
      expect(await factsOf(opportunity.id)).toMatchObject([{ alert_state: 'not_present' }]);
      await sweep();
      expect(await bellFor({ subjectId: opportunity.id, kind: 'crm.opportunity.stalled' })).toEqual([]);
    });

    it('with CRM off, the tick records and tells nothing; switched back on, the next pass does', async () => {
      const opportunity = await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR));
      const tick = h.container.resolve('crmOpportunityStallTick') as () => Promise<void>;
      await withModuleOff('crm', 'deactivated', () => enterSystemScope('test: crm stall tick', tick));
      expect(await factsOf(opportunity.id)).toEqual([]);
      await enterSystemScope('test: crm stall tick', tick);
      expect(await factsOf(opportunity.id)).toMatchObject([{ origin: 'crossed', alert_state: 'bell' }]);
    });

    it('answers whether a pass has work, and has none once it ran', async () => {
      await inProposal(new Date(Date.now() - THRESHOLD * DAY - HOUR));
      expect(await composed().hasStallWork()).toBe(true);
      await sweep();
      expect(await composed().hasStallWork()).toBe(false);
    });
  });
});
