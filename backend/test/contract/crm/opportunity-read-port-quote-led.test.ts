import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OpportunityReadPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import {
  CRM_ADMIN,
  createCrmOpportunity,
  restoreDefaultCrmWorkflow,
  setCrmSetting,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

/**
 * `specs/203-quote-led-crm/` T048 (contracts/events-and-ports.md §6, FR-016, FR-032a, FR-055) —
 * `opportunityReadPort` records carry the stage's true kind beside its legacy projection, the
 * quote a quote's Opportunity belongs to (only while the mode is on) and the payer.
 */
describe('opportunityReadPort — quote-led additions', () => {
  let h: BackendServerHandle;
  let quoteRequestId: string;
  let paired: string;
  let classic: string;
  const port = () => h.container.resolve<OpportunityReadPort>('opportunityReadPort');
  const read = (id: string) => withSystemScope('test: read port', () => port().findById(id));

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    classic = (await createCrmOpportunity(h)).id;
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded();
    quoteRequestId = await whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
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
    const [pair] = (await h
      .em()
      .fork()
      .getConnection()
      .execute(`select "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ?`, [
        quoteRequestId,
      ])) as Array<{ opportunity_id: string }>;
    paired = pair!.opportunity_id;
  });

  afterAll(async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('a quote’s opportunity names its quote and payer while the mode is on; a classic one names neither', async () => {
    const record = await read(paired);
    expect(record).toMatchObject({ stageKind: 'open', statusKind: 'open', quoteRequestId });
    expect(record).toHaveProperty('payerOrganizationId');
    const listed = await withSystemScope('test: read port', () => port().findByIds([paired, classic]));
    expect(listed.find((row) => row.id === paired)?.quoteRequestId).toBe(quoteRequestId);
    expect(await read(classic)).toMatchObject({ quoteRequestId: null, payerOrganizationId: null });
  });

  it('with the mode off no record names a quote', async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    try {
      expect((await read(paired))?.quoteRequestId).toBeNull();
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    }
  });

  it('a closed (not lost) stage reads closed as stageKind and lost as the legacy statusKind', async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    let id: string;
    try {
      id = (await createCrmOpportunity(h)).id;
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    }
    const [closedStage] = (await h
      .em()
      .fork()
      .getConnection()
      .execute(`select "code" from "crm_opportunity_statuses" where "kind" = 'closed' order by "weight" limit 1`)) as Array<{
      code: string;
    }>;
    expect(closedStage, 'the quote-led seed adds a closed stage').toBeDefined();
    await h
      .em()
      .fork()
      .getConnection()
      .execute(`update "crm_opportunities" set "status_code" = ?, "closed_kind" = 'closed', "closed_at" = now() where "id" = ?`, [
        closedStage!.code,
        id,
      ]);
    expect(await read(id)).toMatchObject({ stageKind: 'closed', statusKind: 'lost' });
  });
});
