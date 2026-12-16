import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUILT_IN_QUOTE_TRIGGERS, type OpportunityCommandPort, type QuoteTriggerRegistryPort } from '@endora-commerce/contracts';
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
  seedCrmAdmin,
  setCrmSetting,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';
import { withModuleOff } from '../../helpers/off-state.js';

const MAPPINGS = `${CRM_API}/quote-trigger-mappings`;
/**
 * Triggers another module offers (FR-047): the port fires only a registered trigger, never one of
 * CRM's built-ins. `blog` stands in for the contributor, as in `quote-led-registered-trigger.test.ts`.
 */
const SIGNED = 'test_contract_signed';
const COUNTERSIGNED = 'test_contract_countersigned';
const WITHDRAWN = 'test_contract_withdrawn';
const CLOSED_LATER = 'test_contract_archived';

/**
 * `specs/209-quote-led-crm/` T032, T033 (contracts/admin-api.md §2–4, FR-040, FR-047, A-2) —
 * the trigger mapping routes, the refusal to delete a mapped stage, and
 * `OpportunityCommandPort.applyQuoteTrigger`'s outcomes.
 */
describe('crm quote trigger mapping — routes, refusals, the command port', () => {
  let h: BackendServerHandle;
  let viewer: { cookies: Record<string, string>; undo: () => void };

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const get = (cookies: Record<string, string> = CRM_ADMIN) =>
    h.app.inject({ method: 'GET', url: `${MAPPINGS}?language=pl`, cookies });
  const put = (mappings: Array<{ triggerCode: string; opportunityStatusCode: string }>) =>
    h.app.inject({ method: 'PUT', url: MAPPINGS, cookies: CRM_ADMIN, payload: { mappings } });
  const port = () => h.container.resolve<OpportunityCommandPort>('opportunityCommandPort');

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    viewer = await seedCrmAdmin(h.em(), 'quote-led-viewer', ['crm:read']);
    const registry = h.container.resolve<QuoteTriggerRegistryPort>('quoteTriggerRegistry');
    for (const code of [SIGNED, COUNTERSIGNED, WITHDRAWN, CLOSED_LATER]) {
      registry.register({ ownerModuleId: 'blog', code, labelKey: `quoteTrigger.${code}.label` });
    }
  });

  afterAll(async () => {
    viewer.undo();
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('with the mode off both routes answer 409 CRM_QUOTE_LED_OFF, and the port mode_off', async () => {
    const read = await get();
    expect(read.statusCode, read.body).toBe(409);
    expect(read.json()).toMatchObject({ error: { code: 'CRM_QUOTE_LED_OFF' } });
    const write = await put([]);
    expect(write.statusCode, write.body).toBe(409);
    await expect(
      withSystemScope('test: quote trigger, mode off', () => port().applyQuoteTrigger(crypto.randomUUID(), SIGNED)),
    ).resolves.toEqual({ outcome: 'mode_off' });
  });

  describe('with the mode on', () => {
    beforeAll(async () => {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
      await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded();
    });

    it('GET lists the offered triggers in the reader’s language, and the seeded mapping', async () => {
      const read = await get();
      expect(read.statusCode, read.body).toBe(200);
      const body = read.json() as {
        data: { triggers: Array<{ code: string; label: string; owner: string; builtIn: boolean }>; mappings: unknown[] };
      };
      expect(body.data.triggers.map((trigger) => trigger.code)).toEqual([
        'shared',
        'accepted',
        'converted',
        'rejected',
        'canceled',
        'draft_discarded',
        // `specs/213-quote-base-document/` (admin-api §8) — between draft_discarded and expired.
        'superseded',
        'expired',
        SIGNED,
        COUNTERSIGNED,
        WITHDRAWN,
        CLOSED_LATER,
      ]);
      expect(body.data.triggers[0]).toEqual({ code: 'shared', label: expect.any(String), owner: 'crm', builtIn: true });
      expect(body.data.triggers[0]?.label).not.toBe('shared');
      expect(body.data.mappings).toContainEqual({ triggerCode: 'accepted', opportunityStatusCode: 'won' });
    });

    it('is gated crm:configure', async () => {
      expect((await get(viewer.cookies)).statusCode).toBe(403);
    });

    it('PUT replaces the set; refusals name the rule and write nothing', async () => {
      const before = await sql(`select "trigger_code", "opportunity_status_code" from "crm_quote_trigger_mappings" order by 1`);
      for (const [mappings, token] of [
        [[{ triggerCode: 'shared', opportunityStatusCode: 'nowhere' }], 'trigger_mapping_unknown_status'],
        [[{ triggerCode: 'acme_signed', opportunityStatusCode: 'won' }], 'trigger_mapping_unknown_trigger'],
        [
          [
            { triggerCode: 'shared', opportunityStatusCode: 'shared' },
            { triggerCode: 'shared', opportunityStatusCode: 'qualified' },
          ],
          'trigger_mapping_duplicate',
        ],
      ] as const) {
        const res = await put([...mappings]);
        expect(res.statusCode, res.body).toBe(422);
        expect(res.json()).toMatchObject({ error: { code: 'CRM_WORKFLOW_INVALID', details: { code: token } } });
      }
      expect(await sql(`select "trigger_code", "opportunity_status_code" from "crm_quote_trigger_mappings" order by 1`)).toEqual(
        before,
      );

      const saved = await put([{ triggerCode: 'accepted', opportunityStatusCode: 'won' }]);
      expect(saved.statusCode, saved.body).toBe(200);
      expect((saved.json() as { data: { mappings: unknown[] } }).data.mappings).toEqual([
        { triggerCode: 'accepted', opportunityStatusCode: 'won' },
      ]);
    });

    it('a stage a trigger moves to cannot be deleted (A-2), before anything cascades; unmapped, it can', async () => {
      await put([{ triggerCode: 'expired', opportunityStatusCode: 'expired' }]);
      const edges = await sql(`select count(*)::int as n from "crm_opportunity_status_transitions" where "to_status_code" = 'expired'`);
      const refused = await h.app.inject({ method: 'DELETE', url: `${CRM_API}/statuses/expired`, cookies: CRM_ADMIN });
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({
        error: { code: 'CRM_STATUS_IN_TRIGGER_MAPPING', details: { statusCode: 'expired', triggerCodes: ['expired'] } },
      });
      expect(
        await sql(`select count(*)::int as n from "crm_opportunity_status_transitions" where "to_status_code" = 'expired'`),
      ).toEqual(edges);

      await put([]);
      const removed = await h.app.inject({ method: 'DELETE', url: `${CRM_API}/statuses/expired`, cookies: CRM_ADMIN });
      expect(removed.statusCode, removed.body).toBe(204);
    });

    it('applyQuoteTrigger: a code no module registered is 422; an id with no pairing answers no_pairing', async () => {
      await expect(
        withSystemScope('test: quote trigger, unknown code', () => port().applyQuoteTrigger(crypto.randomUUID(), 'won')),
      ).rejects.toMatchObject({ statusCode: 422 });
      await expect(
        withSystemScope('test: quote trigger, no pairing', () => port().applyQuoteTrigger(crypto.randomUUID(), SIGNED)),
      ).resolves.toEqual({ outcome: 'no_pairing' });
    });

    it('applyQuoteTrigger refuses every built-in (422) and writes nothing: they fire only from the quote’s events', async () => {
      const before = await sql(`select count(*)::int as n from "crm_quote_trigger_outcomes"`);
      for (const trigger of BUILT_IN_QUOTE_TRIGGERS) {
        await expect(
          withSystemScope('test: a forged built-in', () => port().applyQuoteTrigger(crypto.randomUUID(), trigger)),
        ).rejects.toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
      }
      expect(await sql(`select count(*)::int as n from "crm_quote_trigger_outcomes"`)).toEqual(before);
    });

    it('applyQuoteTrigger moves the quote’s opportunity through the mapping, or records why not', async () => {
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
      const apply = (trigger: string) =>
        withSystemScope('test: quote trigger', () => port().applyQuoteTrigger(quoteRequestId, trigger, { reason: 'By hand' }));

      await put([
        { triggerCode: SIGNED, opportunityStatusCode: 'proposal' },
        { triggerCode: COUNTERSIGNED, opportunityStatusCode: 'won' },
      ]);
      // `new` → `proposal` is no edge of the stock workflow.
      await expect(apply(SIGNED)).resolves.toMatchObject({ outcome: 'skipped', code: 'CRM_INVALID_TRANSITION' });
      await expect(apply(WITHDRAWN)).resolves.toEqual({ outcome: 'unmapped' });
      await expect(apply(COUNTERSIGNED)).resolves.toMatchObject({ outcome: 'applied', to: 'won' });
      // Settled: asked again, the same answer and nothing more written.
      await expect(apply(COUNTERSIGNED)).resolves.toMatchObject({ outcome: 'applied', to: 'won' });
      await put([{ triggerCode: CLOSED_LATER, opportunityStatusCode: 'lost' }]);
      await expect(apply(CLOSED_LATER)).resolves.toEqual({ outcome: 'ignored_closed' });

      const [pair] = await sql<{ opportunity_id: string }>(
        `select "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ?`,
        [quoteRequestId],
      );
      expect(
        await sql(
          `select "trigger_code", "outcome" from "crm_quote_trigger_outcomes" where "opportunity_id" = ? order by "occurred_at", "trigger_code"`,
          [pair!.opportunity_id],
        ),
      ).toEqual([
        { trigger_code: SIGNED, outcome: 'skipped' },
        { trigger_code: WITHDRAWN, outcome: 'unmapped' },
        { trigger_code: COUNTERSIGNED, outcome: 'applied' },
        { trigger_code: CLOSED_LATER, outcome: 'ignored_closed' },
      ]);
      const [move] = await sql<{ reason: string }>(
        `select "reason" from "crm_opportunity_status_history" where "opportunity_id" = ? and "cause" = 'quote_trigger'`,
        [pair!.opportunity_id],
      );
      expect(move?.reason).toBe('By hand');
    });

    it('applyQuoteTrigger cannot forge a rejection: refused, nothing moves, nothing is published (SEC-1, FR-047)', async () => {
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
      await put([{ triggerCode: 'rejected', opportunityStatusCode: 'lost' }]);
      const seen: unknown[] = [];
      const off = h.eventBus.on('crm.opportunity.status_changed.v1' as never, (payload: unknown) => {
        seen.push(payload);
      });
      try {
        await expect(
          withSystemScope('test: rejected with words', () =>
            port().applyQuoteTrigger(quoteRequestId, 'rejected', { reason: 'Their own words' }),
          ),
        ).rejects.toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
      } finally {
        off();
      }
      expect(seen).toEqual([]);
      expect(
        await sql(
          `select h."reason" from "crm_opportunity_status_history" h
             join "crm_quote_opportunities" q on q."opportunity_id" = h."opportunity_id"
            where q."quote_request_id" = ? and h."cause" = 'quote_trigger'`,
          [quoteRequestId],
        ),
      ).toEqual([]);
    });

    it('with quote_requests off both routes answer 409, naming why', async () => {
      await withModuleOff('quote_requests', 'deactivated', async () => {
        const read = await get();
        expect(read.statusCode, read.body).toBe(409);
        expect(read.json()).toMatchObject({ error: { code: 'CRM_QUOTE_LED_OFF', details: { reason: 'quote_requests_absent' } } });
      });
    });
  });
});
