import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROJECTS_EVENTS, RFQ_ASSIGNED_EVENT, RFQ_PARTIES_CHANGED_EVENT } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import { runQuoteLedSweepJob } from '../../../../packages/modules/crm/src/backend/workers/quote-led-sweep-worker.js';
import { RECONCILE_DUE_AFTER_SECONDS } from '../../../../packages/modules/crm/src/backend/services/quote-led-sweep-probe.js';
import {
  CRM_ADMIN,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  setCrmSetting,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';
import { makeOrganization } from '../related_payers/fixtures.js';
import { callProjects, createProject, deleteProjects } from '../projects/helpers.js';
// The process's frozen set, at the platform's build output as the server loads it (the precedent
// is `platform/merge-freeze-move-off.test.ts`).
import { mergeFreezeState } from '../../../../packages/platform/dist/tenancy/merge-freeze.js';

const QR = '/api/v1/admin/quote-requests';

type Reconcile = { reconcile(id: string, system: symbol): Promise<string>; hasWork(): Promise<boolean> };

/**
 * `specs/209-quote-led-crm/` T039 – T042 (research R-07, R-08; US1 5, 11, 12; FR-017, FR-019) — a
 * quote's Opportunity follows its quote: the contact, the branch, the payer and the owner follow
 * **in the quote event's own dispatch**, each change one `crm.opportunity.follow_quote` entry
 * naming the fields; a cleared assignee keeps the owner; the quote's Project is followed; the
 * sweep's reconcile catches up a change no event announced, and the trigger catch-up a trigger
 * no handler applied. Mode off: nothing follows.
 */
describe('crm quote-led mode — the opportunity follows its quote', () => {
  let h: BackendServerHandle;
  const projects: string[] = [];
  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const reconciler = () => h.container.resolve('crmQuoteLedReconcileService') as Reconcile;
  /**
   * One job of the sweep's consumer, exactly as composed. The reconcile is reached only through
   * it: CRM's capability is a module-private symbol a test cannot name either.
   */
  const probe = () => h.container.resolve('crmQuoteLedSweepProbe') as { hasWork(): Promise<boolean> };
  const tick = () =>
    runQuoteLedSweepJob({
      tick: h.container.resolve('crmQuoteLedSweepTick') as () => Promise<void>,
      isPresent: () => true,
      hasWork: () => probe().hasWork(),
    });
  /** A stamp older than the reconcile's cadence. */
  const STALE = `${RECONCILE_DUE_AFTER_SECONDS + 60} seconds`;
  /** The pairing's stamp, as Postgres holds it. */
  const stampOf = async (id: string) =>
    (await sql<{ reconciled_at: string }>(`select "reconciled_at"::text from "crm_quote_opportunities" where "quote_request_id" = ?`, [id]))[0]!
      .reconciled_at;
  /** `rfq.assigned.v1` for a quote, as `quote_requests` announces it; the quote itself unchanged. */
  const announceAssigned = (id: string) =>
    whenCrmEventSettled(h, RFQ_ASSIGNED_EVENT, (event) => event['rfqId'] === id, async () => {
      h.eventBus.emit(RFQ_ASSIGNED_EVENT as never, { eventId: randomUUID(), occurredAt: new Date().toISOString(), rfqId: id } as never);
    });
  /** The quote first in the reconcile's queue. */
  const dueFirst = (id: string) =>
    sql(`update "crm_quote_opportunities" set "reconciled_at" = case when "quote_request_id" = ? then null else coalesce("reconciled_at", now()) end`, [id]);

  async function version(id: string): Promise<number> {
    const res = await h.app.inject({ method: 'GET', url: `${QR}/${id}`, cookies: CRM_ADMIN });
    return (res.json() as { data: { version: number } }).data.version;
  }
  /** An operator's draft in the mode, and its Opportunity. */
  async function quote(): Promise<{ id: string; opportunityId: string }> {
    const id = await whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: QR,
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
      [id],
    );
    return { id, opportunityId: pair!.opportunity_id };
  }
  async function account(organizationId: string): Promise<string> {
    const em = h.em().fork();
    const created = em.create(CustomerAccount, {
      organizationId,
      email: `209-follow-${randomUUID().slice(0, 8)}@follow.example`,
      passwordHash: 'x',
      firstName: '209',
      lastName: 'Follow',
    });
    await em.persist(created).flush();
    return created.id;
  }
  const opportunity = async (id: string) =>
    (
      await sql<{ organization_id: string; customer_account_id: string | null; payer_organization_id: string | null; assigned_admin_user_id: string | null }>(
        `select "organization_id", "customer_account_id", "payer_organization_id", "assigned_admin_user_id" from "crm_opportunities" where "id" = ?`,
        [id],
      )
    )[0]!;
  const followEntries = async (opportunityId: string) =>
    sql<{ state_after: { changedFields?: string[]; assignedAdminUserId?: string | null } }>(
      `select "state_after" from "audit_log_entries" where "object_id" = ? and "action" = 'crm.opportunity.follow_quote' order by "acted_at"`,
      [opportunityId],
    );
  async function changeParties(id: string, payload: Record<string, unknown>): Promise<void> {
    await whenCrmEventSettled(h, RFQ_PARTIES_CHANGED_EVENT, (event) => event['rfqId'] === id, async () => {
      const res = await h.app.inject({
        method: 'PATCH',
        url: `${QR}/${id}/parties`,
        cookies: CRM_ADMIN,
        headers: { 'if-match': `"${await version(id)}"` },
        payload,
      });
      expect(res.statusCode, res.body).toBe(200);
    });
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded();
  });

  afterAll(async () => {
    await deleteProjects(h, projects);
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('a contact change is followed in the event’s own dispatch, and named in the history (US1 11)', async () => {
    const { id, opportunityId } = await quote();
    const contact = await account(TEST_ORGANIZATION_ID);
    await changeParties(id, { customerAccountId: contact });
    // No sweep tick ran: the event's subscriber did it.
    expect((await opportunity(opportunityId)).customer_account_id).toBe(contact);
    const entries = await followEntries(opportunityId);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.state_after.changedFields).toEqual(['customerAccountId']);
  });

  it('a branch change moves the opportunity and its pairing; the payer follows (US1 12)', async () => {
    const { id, opportunityId } = await quote();
    const branch = await makeOrganization(h.em(), `209 follow ${id.slice(0, 8)}`);
    const contact = await account(branch);
    // The quote desk's own rules for a branch change are its tests'; what CRM follows is the record.
    await sql(
      `update "quote_requests" set "organization_id" = ?, "customer_account_id" = ?, "payer_organization_id" = ? where "id" = ?`,
      [branch, contact, branch, id],
    );
    await dueFirst(id);
    await tick();
    expect(await opportunity(opportunityId)).toMatchObject({
      organization_id: branch,
      customer_account_id: contact,
      payer_organization_id: branch,
    });
    expect(
      await sql(`select "organization_id" from "crm_quote_opportunities" where "quote_request_id" = ?`, [id]),
    ).toEqual([{ organization_id: branch }]);
    const [entry] = await followEntries(opportunityId);
    expect(entry!.state_after.changedFields).toEqual(
      expect.arrayContaining(['organizationId', 'customerAccountId', 'payerOrganizationId']),
    );
  });

  it('the owner follows a reassignment; a cleared assignee keeps the owner (FR-017)', async () => {
    const { id, opportunityId } = await quote();
    const other = await seedCrmAdmin(h.em(), 'quote-led-follow-owner', ['rfqs:handle', 'crm:read']);
    try {
      await whenCrmEventSettled(h, RFQ_ASSIGNED_EVENT, (event) => event['rfqId'] === id, async () => {
        const res = await h.app.inject({
          method: 'POST',
          url: `${QR}/${id}/assign`,
          cookies: CRM_ADMIN,
          payload: { adminUserId: other.adminUserId },
        });
        expect(res.statusCode, res.body).toBe(200);
      });
      expect((await opportunity(opportunityId)).assigned_admin_user_id).toBe(other.adminUserId);
      const entries = await followEntries(opportunityId);
      expect(entries.at(-1)!.state_after.assignedAdminUserId).toBe(other.adminUserId);

      await sql(`update "quote_requests" set "assigned_admin_user_id" = null where "id" = ?`, [id]);
      await dueFirst(id);
      await tick();
      expect((await opportunity(opportunityId)).assigned_admin_user_id).toBe(other.adminUserId);
      expect(await followEntries(opportunityId)).toHaveLength(entries.length);
    } finally {
      other.undo();
    }
  });

  it('a project link added to and removed from the quote is followed (US1 5)', async () => {
    const { id, opportunityId } = await quote();
    const project = await createProject(h, { title: `Follow ${id}`, organizationIds: [TEST_ORGANIZATION_ID], visibility: 'everyone' });
    projects.push(project.id);
    const opportunityLinks = () =>
      sql(`select "project_id" from "project_links" where "record_kind" = 'opportunity' and "record_id" = ?`, [opportunityId]);
    let linkId = '';
    await whenCrmEventSettled(h, PROJECTS_EVENTS.RECORD_LINKED, (event) => event['recordId'] === id, async () => {
      const linked = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'quote_request', recordId: id } });
      expect(linked.statusCode, linked.body).toBe(201);
      linkId = (linked.json() as { data: { id: string } }).data.id;
    });
    expect(await opportunityLinks()).toEqual([{ project_id: project.id }]);
    await whenCrmEventSettled(h, PROJECTS_EVENTS.RECORD_UNLINKED, (event) => event['recordId'] === id, async () => {
      const removed = await callProjects(h, 'DELETE', `/${project.id}/links/${linkId}`);
      expect(removed.statusCode, removed.body).toBe(204);
    });
    expect(await opportunityLinks()).toEqual([]);
  });

  it('the sweep’s reconcile follows a change no event announced (the safety net)', async () => {
    const { id, opportunityId } = await quote();
    const contact = await account(TEST_ORGANIZATION_ID);
    await sql(`update "quote_requests" set "customer_account_id" = ? where "id" = ?`, [contact, id]);
    await dueFirst(id);
    await tick();
    expect((await opportunity(opportunityId)).customer_account_id).toBe(contact);
  });

  it('a pairing stamp naming an Organization a merge has frozen waits for the merge (FR-047)', async () => {
    const { id } = await quote();
    const frozen = await makeOrganization(h.em(), `209 frozen ${id.slice(0, 8)}`);
    // The stamp is stale and names the frozen loser: the opportunity already matches its quote,
    // so only the SQL stamp would write — it moves the row off the frozen record, which is refused.
    await sql(`update "crm_quote_opportunities" set "organization_id" = ? where "quote_request_id" = ?`, [frozen, id]);
    await dueFirst(id);
    const pairing = () => sql(`select "organization_id" from "crm_quote_opportunities" where "quote_request_id" = ?`, [id]);
    mergeFreezeState.freeze('organization', frozen, randomUUID());
    try {
      await tick();
      expect(await pairing()).toEqual([{ organization_id: frozen }]);
    } finally {
      mergeFreezeState.clear();
    }
    await dueFirst(id);
    await tick();
    expect(await pairing()).toEqual([{ organization_id: TEST_ORGANIZATION_ID }]);
  });

  it('an idle tick in the mode enters no scope: only a pair due for comparison wakes the sweep (issue #120)', async () => {
    const { id } = await quote();
    await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded();
    // Every pair compared just now, nothing waiting to be retried.
    await sql(`update "crm_quote_opportunities" set "reconciled_at" = now() where "state" = 'created'`);
    await sql(`update "crm_quote_opportunities" set "next_attempt_at" = now() + interval '1 hour' where "state" in ('pending', 'failed')`);
    expect(await probe().hasWork()).toBe(false);
    let entered = 0;
    const run = () =>
      runQuoteLedSweepJob({
        tick: async () => {
          entered += 1;
        },
        isPresent: () => true,
        hasWork: () => probe().hasWork(),
      });
    await run();
    expect(entered, 'an idle tick runs no pass').toBe(0);
    // Compared longer ago than the interval: due again.
    await sql(`update "crm_quote_opportunities" set "reconciled_at" = now() - interval '${STALE}' where "quote_request_id" = ?`, [id]);
    expect(await probe().hasWork()).toBe(true);
    await run();
    expect(entered).toBe(1);
  });

  it('an event that changes nothing leaves a resting stamp alone; a stale stamp is renewed by the event and by the sweep (research R-07)', async () => {
    const { id } = await quote();
    // Compared five minutes ago: within the cadence, so an unchanged quote writes nothing.
    await sql(`update "crm_quote_opportunities" set "reconciled_at" = now() - interval '5 minutes' where "quote_request_id" = ?`, [id]);
    const resting = await stampOf(id);
    await announceAssigned(id);
    expect(await stampOf(id)).toBe(resting);
    // Older than the cadence: the event renews it.
    await sql(`update "crm_quote_opportunities" set "reconciled_at" = now() - interval '${STALE}' where "quote_request_id" = ?`, [id]);
    const staleByEvent = await stampOf(id);
    await announceAssigned(id);
    expect(await stampOf(id)).not.toBe(staleByEvent);
    // And the sweep's second branch (compared too long ago, not never) picks it up and renews it.
    await sql(`update "crm_quote_opportunities" set "reconciled_at" = now() where "state" = 'created' and "quote_request_id" <> ?`, [id]);
    await sql(`update "crm_quote_opportunities" set "reconciled_at" = now() - interval '${STALE}' where "quote_request_id" = ?`, [id]);
    const staleBySweep = await stampOf(id);
    await tick();
    expect(await stampOf(id)).not.toBe(staleBySweep);
  });

  it('the sweep applies a trigger the quote’s record owes and no handler applied (catch-up)', async () => {
    const { id, opportunityId } = await quote();
    // Expired with no event: the trigger handler never ran.
    await sql(`update "quote_requests" set "status" = 'Expired' where "id" = ?`, [id]);
    await dueFirst(id);
    await tick();
    const [outcome] = await sql<{ outcome: string }>(
      `select "outcome" from "crm_quote_trigger_outcomes" where "opportunity_id" = ? and "trigger_code" = 'expired'`,
      [opportunityId],
    );
    expect(outcome?.outcome).toBe('applied');
    // Settled once: a second pass moves nothing more.
    await dueFirst(id);
    await tick();
    expect(
      await sql(`select count(*)::int as n from "crm_quote_trigger_outcomes" where "opportunity_id" = ? and "trigger_code" = 'expired'`, [opportunityId]),
    ).toEqual([{ n: 1 }]);
  });

  it('with the mode off nothing follows', async () => {
    const { id, opportunityId } = await quote();
    const before = await opportunity(opportunityId);
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    try {
      await changeParties(id, { customerAccountId: await account(TEST_ORGANIZATION_ID) });
      expect(await opportunity(opportunityId)).toEqual(before);
      // Not even CRM's own reconcile runs without its capability.
      await expect(reconciler().reconcile(id, Symbol('forged'))).rejects.toThrow(/quoteLedSystem/);
      await dueFirst(id);
      await tick();
      expect(await opportunity(opportunityId)).toEqual(before);
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    }
  });
});
