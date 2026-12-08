import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OpportunityCommandPort, QuoteTriggerRegistryPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import {
  CRM_ADMIN,
  CRM_API,
  restoreDefaultCrmWorkflow,
  setCrmSetting,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

const MAPPINGS = `${CRM_API}/quote-trigger-mappings`;
/** The trigger another module offers here — not one of CRM's seven built-ins. */
const TRIGGER = 'contract_signed';

/**
 * `specs/203-quote-led-crm/` T049 (US6 scenario 3, FR-047) — a module other than CRM registers
 * its own quote trigger through the `quoteTriggerRegistry` seam: the trigger mapping lists it
 * under its owner, an operator maps it to a stage, and the module fires it through
 * `opportunityCommandPort.applyQuoteTrigger`, which moves the quote's Opportunity with cause
 * `quote_trigger` and records the outcome, exactly as a built-in trigger does.
 *
 * The registry is a contribution seam with no withdrawal, so the contributor here is `blog`
 * (a present, operator-toggleable module, as in `transition-hooks.test.ts`), registering from
 * the test the way a contribution-only boot hook would.
 */
describe('crm quote-led mode — a trigger another module registers (US6 3)', () => {
  let h: BackendServerHandle;

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const port = () => h.container.resolve<OpportunityCommandPort>('opportunityCommandPort');
  const fire = (quoteRequestId: string, reason?: string) =>
    withSystemScope('test: a registered quote trigger', () =>
      port().applyQuoteTrigger(quoteRequestId, TRIGGER, reason === undefined ? {} : { reason }),
    );

  async function quoteLedQuote(): Promise<{ quoteRequestId: string; opportunityId: string }> {
    const quoteRequestId = await whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/quote-requests',
        cookies: CRM_ADMIN,
        payload: {
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { data: { id: string } }).data.id;
    });
    const [pair] = await sql<{ opportunity_id: string }>(
      `select "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ? and "state" = 'created'`,
      [quoteRequestId],
    );
    expect(pair, 'the quote got its opportunity').toBeDefined();
    return { quoteRequestId, opportunityId: pair!.opportunity_id };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    expect(['seeded', 'already-seeded']).toContain(
      await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded(),
    );
  });

  afterAll(async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('before it is registered the code is refused, by the port and by the mapping', async () => {
    await expect(fire(crypto.randomUUID())).rejects.toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
    const refused = await h.app.inject({
      method: 'PUT',
      url: MAPPINGS,
      cookies: CRM_ADMIN,
      payload: { mappings: [{ triggerCode: TRIGGER, opportunityStatusCode: 'won' }] },
    });
    expect(refused.statusCode, refused.body).toBe(422);
  });

  it('registered, it is listed under its owner, can be mapped, and fired moves the quote’s opportunity', async () => {
    h.container.resolve<QuoteTriggerRegistryPort>('quoteTriggerRegistry').register({
      ownerModuleId: 'blog',
      code: TRIGGER,
      labelKey: 'quoteTrigger.contractSigned.label',
    });

    const listed = await h.app.inject({ method: 'GET', url: MAPPINGS, cookies: CRM_ADMIN });
    expect(listed.statusCode, listed.body).toBe(200);
    const { triggers } = (listed.json() as { data: { triggers: Array<Record<string, unknown>> } }).data;
    // No bundle holds the label: the code is the answer, never a raw key.
    expect(triggers.find((trigger) => trigger.code === TRIGGER)).toEqual({
      code: TRIGGER,
      label: TRIGGER,
      owner: 'blog',
      builtIn: false,
    });
    expect(triggers.filter((trigger) => trigger.builtIn === true)).toHaveLength(7);

    const current = (listed.json() as { data: { mappings: Array<{ triggerCode: string; opportunityStatusCode: string }> } })
      .data.mappings;
    const mapped = await h.app.inject({
      method: 'PUT',
      url: MAPPINGS,
      cookies: CRM_ADMIN,
      payload: { mappings: [...current, { triggerCode: TRIGGER, opportunityStatusCode: 'won' }] },
    });
    expect(mapped.statusCode, mapped.body).toBe(200);

    const { quoteRequestId, opportunityId } = await quoteLedQuote();
    await expect(fire(quoteRequestId, 'Signed on paper')).resolves.toEqual({ outcome: 'applied', opportunityId, to: 'won' });

    const [opportunity] = await sql<{ status_code: string; closed_kind: string | null }>(
      `select "status_code", "closed_kind" from "crm_opportunities" where "id" = ?`,
      [opportunityId],
    );
    expect(opportunity).toEqual({ status_code: 'won', closed_kind: 'won' });
    expect(
      await sql(
        `select "to_status_code", "cause", "cause_trigger", "cause_quote_request_id", "reason"
           from "crm_opportunity_status_history" where "opportunity_id" = ? and "cause" = 'quote_trigger'`,
        [opportunityId],
      ),
    ).toEqual([
      {
        to_status_code: 'won',
        cause: 'quote_trigger',
        cause_trigger: TRIGGER,
        cause_quote_request_id: quoteRequestId,
        reason: 'Signed on paper',
      },
    ]);
    expect(
      await sql(`select "trigger_code", "outcome" from "crm_quote_trigger_outcomes" where "opportunity_id" = ?`, [
        opportunityId,
      ]),
    ).toEqual([{ trigger_code: TRIGGER, outcome: 'applied' }]);

    // Settled: fired again, the same answer and no second move.
    await expect(fire(quoteRequestId)).resolves.toMatchObject({ outcome: 'applied', to: 'won' });
    const moves = await sql(
      `select 1 from "crm_opportunity_status_history" where "opportunity_id" = ? and "cause" = 'quote_trigger'`,
      [opportunityId],
    );
    expect(moves).toHaveLength(1);
  });

  it('mapped to nothing, the registered trigger is recorded as unmapped and moves nothing', async () => {
    const listed = await h.app.inject({ method: 'GET', url: MAPPINGS, cookies: CRM_ADMIN });
    const current = (listed.json() as { data: { mappings: Array<{ triggerCode: string; opportunityStatusCode: string }> } })
      .data.mappings;
    const unmapped = await h.app.inject({
      method: 'PUT',
      url: MAPPINGS,
      cookies: CRM_ADMIN,
      payload: { mappings: current.filter((mapping) => mapping.triggerCode !== TRIGGER) },
    });
    expect(unmapped.statusCode, unmapped.body).toBe(200);

    const { quoteRequestId, opportunityId } = await quoteLedQuote();
    await expect(fire(quoteRequestId)).resolves.toEqual({ outcome: 'unmapped' });
    const [opportunity] = await sql<{ status_code: string }>(`select "status_code" from "crm_opportunities" where "id" = ?`, [
      opportunityId,
    ]);
    expect(opportunity!.status_code).toBe('new');
  });
});
