import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import { runQuoteLedSweepJob } from '../../../../packages/modules/crm/src/backend/workers/quote-led-sweep-worker.js';
import {
  CRM_ADMIN,
  CRM_API,
  CRM_CUSTOMER,
  restoreDefaultCrmWorkflow,
  setCrmCountingStatuses,
  setCrmSetting,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

const QR = '/api/v1/admin/quote-requests';

/**
 * `specs/213-quote-base-document/` T033 (FR-030 – FR-034, SC-005; research R-09) — in quote-led mode a
 * base quote closed by the share of a quote derived from it moves its Opportunity through the
 * `superseded` trigger, to the stage the first switch-on seeded under that code, which closes it
 * without losing it. The derived quote has its own Opportunity. Nothing moves when the trigger is
 * unmapped, the base was kept open, its Opportunity is already closed or won; a dropped event is caught
 * up by the sweep, once; the value counts a *Superseded* quote only when that status is selected; with
 * the mode off, or CRM off, nothing happens.
 */
describe('crm quote-led mode — a superseded base quote moves its opportunity', () => {
  let h: BackendServerHandle;

  const sql = <T>(statement: string, params: unknown[] = []) => h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const settle = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 10_000, interval: 50 });
  const opportunityOf = async (quoteRequestId: string) =>
    (
      await sql<{ opportunity_id: string | null }>(
        `select "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ? and "state" = 'created'`,
        [quoteRequestId],
      )
    )[0]?.opportunity_id ?? null;
  const opportunity = async (id: string) =>
    (await sql<{ status_code: string; closed_kind: string | null }>(`select "status_code", "closed_kind" from "crm_opportunities" where "id" = ?`, [id]))[0]!;
  const supersededOutcomes = (opportunityId: string) =>
    sql<{ outcome: string; target_status_code: string | null }>(
      `select "outcome", "target_status_code" from "crm_quote_trigger_outcomes" where "opportunity_id" = ? and "trigger_code" = 'superseded'`,
      [opportunityId],
    );
  const opportunityValue = async (opportunityId: string) => {
    const res = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${opportunityId}`, cookies: CRM_ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return Number((res.json() as { data: { value: string } }).data.value);
  };
  const probe = () => h.container.resolve('crmQuoteLedSweepProbe') as { hasWork(): Promise<boolean> };
  const tick = () =>
    runQuoteLedSweepJob({ tick: h.container.resolve('crmQuoteLedSweepTick') as () => Promise<void>, isPresent: () => true, hasWork: () => probe().hasWork() });
  const dueFirst = (id: string) =>
    sql(`update "crm_quote_opportunities" set "reconciled_at" = case when "quote_request_id" = ? then null else coalesce("reconciled_at", now()) end`, [id]);

  async function createA(): Promise<string> {
    return whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: QR,
        cookies: CRM_ADMIN,
        payload: { organizationId: TEST_ORGANIZATION_ID, customerAccountId: TEST_CUSTOMER_ID, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 10 }] },
      });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { data: { id: string } }).data.id;
    });
  }
  async function deriveB(a: string, onShare: 'close' | 'keep_open' = 'close'): Promise<string> {
    const [line] = await sql<{ id: string }>(`select "id" from "quote_request_items" where "quote_request_id" = ? order by "position"`, [a]);
    return whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: QR,
        cookies: CRM_ADMIN,
        payload: {
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          baseQuoteRequestId: a,
          baseQuoteOnShare: onShare,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 9, baseLineId: line!.id }],
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { data: { id: string } }).data.id;
    });
  }
  const share = async (id: string, confirmed?: string) => {
    const res = await h.app.inject({ method: 'POST', url: `${QR}/${id}/share`, cookies: CRM_ADMIN, payload: confirmed ? { confirmedBaseQuoteStatus: confirmed } : {} });
    expect(res.statusCode, res.body).toBe(200);
  };
  /** Share B, and wait until CRM has handled the closure of A that it announced. */
  const shareClosing = (a: string, b: string, confirmed?: string) =>
    whenCrmEventSettled(h, 'rfq.superseded.v1', (event) => event['rfqId'] === a, () => share(b, confirmed));
  const mappings = async (entries: Record<string, string>) => {
    const res = await h.app.inject({
      method: 'PUT',
      url: `${CRM_API}/quote-trigger-mappings`,
      cookies: CRM_ADMIN,
      payload: { mappings: Object.entries(entries).map(([triggerCode, opportunityStatusCode]) => ({ triggerCode, opportunityStatusCode })) },
    });
    expect(res.statusCode, res.body).toBe(200);
  };
  const SEEDED = { shared: 'shared', accepted: 'won', converted: 'won', rejected: 'lost', canceled: 'lost', draft_discarded: 'discarded', superseded: 'superseded', expired: 'expired' };

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    // The first switch-on of the mode seeds the defaults, the superseded mapping among them (FR-033).
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded();
  }, 120_000);
  afterAll(async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('the first switch-on mapped superseded to the stage seeded under that code', async () => {
    expect(await sql(`select "opportunity_status_code" from "crm_quote_trigger_mappings" where "trigger_code" = 'superseded'`)).toEqual([
      { opportunity_status_code: 'superseded' },
    ]);
  });

  it('A moves to the mapped stage, closed and not lost; B has an Opportunity of its own', async () => {
    const a = await createA();
    const b = await deriveB(a);
    const oppA = (await opportunityOf(a))!;
    const oppB = (await opportunityOf(b))!;
    expect(oppB).not.toBeNull();
    expect(oppB).not.toBe(oppA);
    await shareClosing(a, b);
    await settle(async () => expect((await opportunity(oppA)).status_code).toBe('superseded'));
    expect((await opportunity(oppA)).closed_kind).not.toBe('lost');
    expect(await supersededOutcomes(oppA)).toEqual([{ outcome: 'applied', target_status_code: 'superseded' }]);
    // B's own Opportunity follows B's own share, not A's closure.
    expect(await supersededOutcomes(oppB)).toEqual([]);
    expect((await opportunity(oppB)).status_code).toBe('shared');
  });

  it('kept open: no closure, nothing moves', async () => {
    const a = await createA();
    const b = await deriveB(a, 'keep_open');
    const oppA = (await opportunityOf(a))!;
    const before = await opportunity(oppA);
    await share(b);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await opportunity(oppA)).toEqual(before);
    expect(await supersededOutcomes(oppA)).toEqual([]);
  });

  it('won: an accepted A’s Opportunity is closed in its accepted stage and stays there', async () => {
    const a = await createA();
    const b = await deriveB(a);
    await share(a);
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${a}`, cookies: CRM_CUSTOMER });
    const revision = (detail.json() as { data: { currentRevisionNumber: number } }).data.currentRevisionNumber;
    const oppA = (await opportunityOf(a))!;
    await whenCrmEventSettled(h, 'rfq.approved.v1', (event) => event['rfqId'] === a, async () => {
      const res = await h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${a}/accept-revision`, cookies: CRM_CUSTOMER, payload: { expectedRevisionNumber: revision } });
      expect(res.statusCode, res.body).toBe(200);
    });
    await settle(async () => expect((await opportunity(oppA)).status_code).toBe('won'));
    await shareClosing(a, b, 'Approved');
    await settle(async () => expect(await supersededOutcomes(oppA)).toEqual([{ outcome: 'ignored_closed', target_status_code: null }]));
    expect((await opportunity(oppA)).status_code).toBe('won');
  });

  it('already closed: the Opportunity is never reopened', async () => {
    const a = await createA();
    const b = await deriveB(a);
    const oppA = (await opportunityOf(a))!;
    await sql(`update "crm_opportunities" set "status_code" = 'lost', "closed_kind" = 'lost', "closed_at" = now() where "id" = ?`, [oppA]);
    await shareClosing(a, b);
    await settle(async () => expect(await supersededOutcomes(oppA)).toEqual([{ outcome: 'ignored_closed', target_status_code: null }]));
    expect((await opportunity(oppA)).status_code).toBe('lost');
  });

  it('unmapped: nothing moves; an older installation’s seed does not map it either', async () => {
    const { superseded: _dropped, ...others } = SEEDED;
    void _dropped;
    await mappings(others);
    try {
      // Off and on again: the seed is once-only, so the trigger stays unmapped (FR-033).
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
      expect(await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded()).toBe('already-seeded');
      expect(await sql(`select 1 from "crm_quote_trigger_mappings" where "trigger_code" = 'superseded'`)).toEqual([]);
      const a = await createA();
      const b = await deriveB(a);
      await share(a);
      const oppA = (await opportunityOf(a))!;
      await settle(async () => expect((await opportunity(oppA)).status_code).toBe('shared'));
      await shareClosing(a, b);
      await settle(async () => expect(await supersededOutcomes(oppA)).toEqual([{ outcome: 'unmapped', target_status_code: null }]));
      expect((await opportunity(oppA)).status_code).toBe('shared');
    } finally {
      await mappings(SEEDED);
    }
  });

  it('a dropped event is caught up by the sweep, once; an accepted one lands in its accepted stage first', async () => {
    const a = await createA();
    const oppA = (await opportunityOf(a))!;
    // Superseded with no event: the handler never ran.
    await sql(`update "quote_requests" set "status" = 'Superseded', "superseded_at" = now() where "id" = ?`, [a]);
    await dueFirst(a);
    await tick();
    expect(await supersededOutcomes(oppA)).toEqual([{ outcome: 'applied', target_status_code: 'superseded' }]);
    await dueFirst(a);
    await tick();
    expect(await supersededOutcomes(oppA)).toHaveLength(1);
    expect((await opportunity(oppA)).status_code).toBe('superseded');

    const accepted = await createA();
    const oppAccepted = (await opportunityOf(accepted))!;
    await sql(
      `update "quote_requests" set "status" = 'Superseded', "superseded_at" = now(), "approved_at" = now(), "shared_with_customer" = true, "shared_at" = now() where "id" = ?`,
      [accepted],
    );
    await dueFirst(accepted);
    await tick();
    expect((await opportunity(oppAccepted)).status_code).toBe('won');
    expect(await supersededOutcomes(oppAccepted)).toEqual([{ outcome: 'ignored_closed', target_status_code: null }]);
  });

  it('the value counts a Superseded quote only when that status is selected', async () => {
    const counted = await setCrmCountingStatuses(h, { order: ['new'], quoteRequest: ['Created from admin'] });
    expect(counted.statusCode, counted.body).toBe(202);
    const a = await createA();
    const b = await deriveB(a);
    const oppA = (await opportunityOf(a))!;
    await settle(async () => expect(await opportunityValue(oppA)).toBe(20));
    await shareClosing(a, b);
    await settle(async () => expect(await opportunityValue(oppA)).toBe(0));

    const selected = await setCrmCountingStatuses(h, { order: ['new'], quoteRequest: ['Created from admin', 'Superseded'] });
    expect(selected.statusCode, selected.body).toBe(202);
    const a2 = await createA();
    const b2 = await deriveB(a2);
    const oppA2 = (await opportunityOf(a2))!;
    await shareClosing(a2, b2);
    await settle(async () => expect((await opportunity(oppA2)).status_code).toBe('superseded'));
    expect(await opportunityValue(oppA2)).toBe(20);
  });

  it('mode off: the closure still happens, nothing moves in CRM', async () => {
    const a = await createA();
    const b = await deriveB(a);
    const oppA = (await opportunityOf(a))!;
    const before = await opportunity(oppA);
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    try {
      await shareClosing(a, b);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await opportunity(oppA)).toEqual(before);
      expect(await supersededOutcomes(oppA)).toEqual([]);
      expect(await sql(`select "status" from "quote_requests" where "id" = ?`, [a])).toEqual([{ status: 'Superseded' }]);
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    }
  });

  it('CRM off: the closure still happens, nothing is recorded in CRM', async () => {
    const a = await createA();
    const b = await deriveB(a);
    const oppA = (await opportunityOf(a))!;
    const before = await opportunity(oppA);
    await withModuleOff('crm', 'deactivated', async () => {
      await share(b);
    });
    expect(await sql(`select "status" from "quote_requests" where "id" = ?`, [a])).toEqual([{ status: 'Superseded' }]);
    expect(await opportunity(oppA)).toEqual(before);
    expect(await supersededOutcomes(oppA)).toEqual([]);
  });
});
