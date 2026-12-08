import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import {
  restoreDefaultCrmWorkflow,
  setCrmSetting,
  submitCrmQuoteRequest,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { runQuoteLedSweepJob } from '../../../../packages/modules/crm/src/backend/workers/quote-led-sweep-worker.js';

/**
 * `specs/203-quote-led-crm/` T026 (research R-03) — a quote whose Opportunity could not be
 * created is retried by the sweep: the next tick creates it; a stale `pending` row is picked up
 * and counted; the mode switched off before the retry abandons the row (`mode_off`); ten
 * attempts abandon it; the stored error is capped and emptied on success; with CRM off the sweep
 * reads nothing.
 */
describe('crm quote-led mode — retry of a failed creation', () => {
  let h: BackendServerHandle;

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;

  type Row = { state: string; skip_reason: string | null; attempts: number; last_error: string | null; opportunity_id: string | null };
  const pairing = async (id: string) =>
    (
      await sql<Row>(
        `select "state", "skip_reason", "attempts", "last_error", "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ?`,
        [id],
      )
    )[0];

  const service = () => h.container.resolve('crmOpportunityService') as { createForDocument: (...args: unknown[]) => Promise<unknown> };
  const sweepService = () => h.container.resolve('crmQuoteLedSweepService') as { hasWork(): Promise<boolean> };

  /** One job of the consumer, exactly as composed. */
  const tick = () =>
    runQuoteLedSweepJob({
      tick: h.container.resolve('crmQuoteLedSweepTick') as () => Promise<void>,
      isPresent: () => true,
      hasWork: () => sweepService().hasWork(),
    });

  const due = (id: string) => sql(`update "crm_quote_opportunities" set "next_attempt_at" = now() - interval '1 second' where "quote_request_id" = ?`, [id]);

  /** A submitted quote whose first create throws `error`. */
  async function failedOnce(error: Error = new Error('database went away')): Promise<string> {
    vi.spyOn(service(), 'createForDocument').mockRejectedValueOnce(error);
    const quote = await whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));
    return quote.id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
  });

  afterAll(async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await teardownBackendServer(h);
  });

  it('records the failure, then the next tick creates the opportunity and empties the error', async () => {
    const id = await failedOnce();
    expect(await pairing(id)).toMatchObject({ state: 'failed', attempts: 1, opportunity_id: null });
    expect((await pairing(id))?.last_error).toContain('database went away');
    // Not due yet: a tick does nothing for it.
    await tick();
    expect((await pairing(id))?.state).toBe('failed');
    await due(id);
    await tick();
    const after = await pairing(id);
    expect(after).toMatchObject({ state: 'created', last_error: null, attempts: 2 });
    expect(after?.opportunity_id).toEqual(expect.any(String));
  });

  it('caps the stored error at 4 000 characters', async () => {
    const id = await failedOnce(new Error('x'.repeat(6000)));
    expect((await pairing(id))?.last_error).toHaveLength(4000);
  });

  it('picks up a stale pending row (a crash between claim and create) and counts it as an attempt', async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    const quote = await whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    await sql(
      `insert into "crm_quote_opportunities" ("id","quote_request_id","quote_business_id","organization_id","state","attempts","next_attempt_at","created_at","updated_at")
       select gen_random_uuid(), "id", "business_id", "organization_id", 'pending', 0, now() - interval '6 minutes', now(), now()
         from "quote_requests" where "id" = ?`,
      [quote.id],
    );
    await tick();
    expect(await pairing(quote.id)).toMatchObject({ state: 'created', attempts: 1 });
  });

  it('abandons the row with mode_off when the mode was switched off before the retry', async () => {
    const id = await failedOnce();
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await due(id);
    await tick();
    expect(await pairing(id)).toMatchObject({ state: 'abandoned', skip_reason: 'mode_off', opportunity_id: null });
  });

  it('abandons the row at the tenth attempt', async () => {
    const id = await failedOnce();
    await sql(`update "crm_quote_opportunities" set "attempts" = 9 where "quote_request_id" = ?`, [id]);
    vi.spyOn(service(), 'createForDocument').mockRejectedValue(new Error('still down'));
    await due(id);
    await tick();
    expect(await pairing(id)).toMatchObject({ state: 'abandoned', skip_reason: 'attempts_exhausted', attempts: 10 });
  });

  it('reads nothing while CRM is off (FR-004)', async () => {
    const id = await failedOnce();
    await due(id);
    await withModuleOff('crm', 'deactivated', async () => {
      await enterSystemScope('test: crm quote-led sweep while off', () =>
        (h.container.resolve('crmQuoteLedSweepTick') as () => Promise<void>)(),
      );
    });
    expect(await pairing(id)).toMatchObject({ state: 'failed', attempts: 1 });
  });
});
