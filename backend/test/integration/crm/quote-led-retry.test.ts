import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import {
  restoreDefaultCrmWorkflow,
  seedCrmOrganization,
  setCrmSetting,
  submitCrmQuoteRequest,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { runQuoteLedSweepJob } from '../../../../packages/modules/crm/src/backend/workers/quote-led-sweep-worker.js';
import { QuoteLedSweepService } from '../../../../packages/modules/crm/src/backend/services/quote-led-sweep-service.js';

/**
 * `specs/209-quote-led-crm/` T026 (research R-03) — a quote whose Opportunity could not be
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
  const probe = () => h.container.resolve('crmQuoteLedSweepProbe') as { hasWork(): Promise<boolean> };

  /** One job of the consumer, exactly as composed. */
  const tick = () =>
    runQuoteLedSweepJob({
      tick: h.container.resolve('crmQuoteLedSweepTick') as () => Promise<void>,
      isPresent: () => true,
      hasWork: () => probe().hasWork(),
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

  it('creates the opportunity in the Organization the row is pinned to', async () => {
    const id = await failedOnce();
    await due(id);
    await tick();
    const [row] = await sql<{ pairing_org: string; opportunity_org: string }>(
      `select p."organization_id" as "pairing_org", o."organization_id" as "opportunity_org"
         from "crm_quote_opportunities" p join "crm_opportunities" o on o."id" = p."opportunity_id"
        where p."quote_request_id" = ?`,
      [id],
    );
    expect(row?.opportunity_org).toBe(row?.pairing_org);
  });

  it('writes nothing for a row whose Organization is not its quote’s (R-03, pinned per row)', async () => {
    const id = await failedOnce();
    const elsewhere = await seedCrmOrganization(h.em(), `Retry elsewhere ${id.slice(0, 8)}`);
    await sql(`update "crm_quote_opportunities" set "organization_id" = ? where "quote_request_id" = ?`, [elsewhere, id]);
    await due(id);
    const opportunitiesBefore = await sql<{ n: number }>(`select count(*)::int as "n" from "crm_opportunities"`);
    await tick();
    const after = await pairing(id);
    expect(after).toMatchObject({ state: 'failed', attempts: 2, opportunity_id: null });
    expect(after?.last_error).toContain('Organization');
    const opportunitiesAfter = await sql<{ n: number }>(`select count(*)::int as "n" from "crm_opportunities"`);
    expect(opportunitiesAfter[0]?.n).toBe(opportunitiesBefore[0]?.n);
  });

  it('skips a row another worker holds (skip locked) and takes it on a later tick', async () => {
    const id = await failedOnce();
    await due(id);
    const em = h.em().fork();
    await em.transactional(async (tx) => {
      await tx.execute(`select "id" from "crm_quote_opportunities" where "quote_request_id" = ? for update`, [id]);
      await tick();
      // Read on another connection: the held row is untouched.
      expect(await pairing(id)).toMatchObject({ state: 'failed', attempts: 1 });
    });
    await tick();
    expect((await pairing(id))?.state).toBe('created');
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

  it('a retry that could not read its quote leaves a trace on the row, and a throw does not stop the pass', async () => {
    const unread = await failedOnce();
    const thrown = await failedOnce();
    const auto = h.container.resolve('crmOpportunityAutoCreateService') as {
      retryQuoteLed: (quoteRequestId: string, organizationId: string) => Promise<string>;
    };
    const original = auto.retryQuoteLed.bind(auto);
    vi.spyOn(auto, 'retryQuoteLed').mockImplementation(async (quoteRequestId, organizationId) => {
      if (quoteRequestId === unread) return 'document-not-found';
      if (quoteRequestId === thrown) throw new Error('the quote read port timed out');
      return original(quoteRequestId, organizationId);
    });
    await due(unread);
    await due(thrown);
    await tick();
    expect(await pairing(unread)).toMatchObject({
      state: 'failed',
      attempts: 2,
      last_error: expect.stringContaining('could not be read'),
    });
    expect(await pairing(thrown)).toMatchObject({
      state: 'failed',
      attempts: 2,
      last_error: expect.stringContaining('the quote read port timed out'),
    });
  });

  it('a create that outlives its timeout is recorded failed, then its late success settles the row created — once', async () => {
    const id = await failedOnce();
    const original = service().createForDocument.bind(service());
    let finished: () => void = () => undefined;
    const done = new Promise<void>((resolve) => (finished = resolve));
    vi.spyOn(service(), 'createForDocument').mockImplementationOnce(async (...args: unknown[]) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      try {
        return await original(...args);
      } finally {
        finished();
      }
    });
    // The composed sweep, with a short bound: what a slow database does to a 30 s one.
    const cradle = h.container.cradle as unknown as Record<string, unknown>;
    const sweep = new QuoteLedSweepService({
      commandBus: cradle['commandBus'] as never,
      settings: cradle['settingsReadPort'] as never,
      pairing: cradle['crmQuoteLedPairingService'] as never,
      retry: (quoteRequestId, organizationId) =>
        (cradle['crmOpportunityAutoCreateService'] as { retryQuoteLed: (a: string, b: string) => Promise<never> }).retryQuoteLed(
          quoteRequestId,
          organizationId,
        ),
      log: { error: vi.fn() },
      timeoutMs: 50,
    });
    await due(id);
    await enterSystemScope('test: a slow create', () => sweep.retryDue());
    expect(await pairing(id)).toMatchObject({ state: 'failed', attempts: 2, opportunity_id: null });
    expect((await pairing(id))?.last_error).toContain('took longer than 50 ms');

    await done;
    await vi.waitFor(async () => expect((await pairing(id))?.state).toBe('created'), { timeout: 5_000, interval: 50 });
    const after = await pairing(id);
    expect(after).toMatchObject({ state: 'created', last_error: null });
    // Nothing is due any more: a later tick makes no second opportunity.
    await tick();
    const links = await sql<{ opportunity_id: string }>(
      `select "opportunity_id" from "crm_opportunity_links" where "document_kind" = 'quote_request' and "document_id" = ?`,
      [id],
    );
    expect(links).toEqual([{ opportunity_id: after?.opportunity_id }]);
    expect((await pairing(id))?.opportunity_id).toBe(after?.opportunity_id);
  });

  it('gives a row up a day after its first failure, whatever its attempts (24 h)', async () => {
    const id = await failedOnce();
    await sql(`update "crm_quote_opportunities" set "first_failed_at" = now() - interval '25 hours' where "quote_request_id" = ?`, [id]);
    vi.spyOn(service(), 'createForDocument').mockRejectedValue(new Error('still down'));
    await due(id);
    await tick();
    expect(await pairing(id)).toMatchObject({ state: 'abandoned', skip_reason: 'attempts_exhausted', attempts: 2, opportunity_id: null });
  });

  it('clears the error text of a terminal row 90 days after it settled, keeping its code (retention)', async () => {
    const expired = await failedOnce(new Error('connection reset by peer'));
    const kept = await failedOnce(new Error('connection reset by peer'));
    const settle = (id: string, daysAgo: number) =>
      sql(
        `update "crm_quote_opportunities"
            set "state" = 'abandoned', "skip_reason" = 'attempts_exhausted', "next_attempt_at" = null,
                "updated_at" = now() - (? || ' days')::interval
          where "quote_request_id" = ?`,
        [String(daysAgo), id],
      );
    await settle(expired, 91);
    await settle(kept, 89);
    expect(await probe().hasWork(), 'the expired text is work').toBe(true);
    await tick();
    const after = await sql<{ quote_request_id: string; state: string; last_error: string | null; last_error_code: string | null }>(
      `select "quote_request_id", "state", "last_error", "last_error_code" from "crm_quote_opportunities"
        where "quote_request_id" = any(?::uuid[])`,
      [`{${expired},${kept}}`],
    );
    const byId = new Map(after.map((row) => [row.quote_request_id, row]));
    expect(byId.get(expired)).toMatchObject({ state: 'abandoned', last_error: null, last_error_code: expect.any(String) });
    expect(byId.get(kept)).toMatchObject({ state: 'abandoned', last_error: expect.stringContaining('connection reset') });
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
