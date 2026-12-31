import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, type CustomerAccountAnonymizedEventV1 } from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import {
  CRM_ADMIN,
  CRM_API,
  CRM_CUSTOMER,
  createCrmOpportunity,
  linkCrmOrder,
  restoreDefaultCrmWorkflow,
  seedCrmOrder,
  seedCrmOrganization,
  setCrmSetting,
  submitCrmQuoteRequest,
  transitionCrmOpportunity,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

interface Erasure {
  hasWork(): Promise<boolean>;
  reconcile(): Promise<void>;
}

const PERSONAL = 'crm.opportunity.erase_personal_texts';
const DECLINES = 'crm.opportunity.erase_decline_reasons';
/** Every text the administrators wrote; none may be left anywhere of an erased Opportunity. */
const TEXTS = ['a private description', 'an earlier description', 'a private note', 'a deleted note', 'a private message', 'a private event', 'an event text', 'a typed reason'];

/** Issue #3914 — the texts about an anonymised person, and the person's own decline, in the CRM. */
describe('crm — texts after an anonymisation', () => {
  let h: BackendServerHandle;

  const sql = async <T>(query: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(query, params)) as T[];
  const erasure = (): Erasure => h.container.resolve<Erasure>('crmOpportunityTextErasure');
  const reconcile = (): Promise<void> => enterSystemScope('test: crm text erasure', () => erasure().reconcile());

  async function ok(method: 'POST' | 'PATCH' | 'DELETE', path: string, payload?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await h.app.inject({ method, url: `${CRM_API}${path}`, cookies: CRM_ADMIN, ...(payload ? { payload } : {}) });
    expect(response.statusCode, `${method} ${path}: ${response.body}`).toBeLessThan(300);
    return response.body === '' ? {} : (response.json() as { data: Record<string, unknown> }).data;
  }

  /** An Organization with one member: `live`, `deleted` (it can still be restored) or `anonymized`. */
  async function person(state: 'live' | 'deleted' | 'anonymized', isPersonal = true): Promise<{ organizationId: string; customerAccountId: string }> {
    const organizationId = await seedCrmOrganization(h.em(), 'person');
    if (isPersonal) await sql(`update "organizations" set "is_personal" = true, "tax_id" = null where "id" = ?`, [organizationId]);
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      email: `${randomUUID()}@crm-texts.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Crm',
      lastName: 'Texts',
      deletedAt: state === 'live' ? null : new Date(),
      anonymizedAt: state === 'anonymized' ? new Date() : null,
    } as never);
    await em.persist(row).flush();
    return { organizationId, customerAccountId: row.id };
  }

  const announce = (who: { organizationId: string; customerAccountId: string }): Promise<void> =>
    // Inside a scope, so the subscribers have finished when this returns.
    h.eventBus.run(async () => {
      h.eventBus.emit(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        ...who,
      } satisfies CustomerAccountAnonymizedEventV1);
    });

  /** An Opportunity with a text in every place, written through the API. */
  async function written(organizationId: string): Promise<string> {
    const { id } = await createCrmOpportunity(h, { organizationId, title: 'Typed by hand', description: 'an earlier description' });
    await ok('PATCH', `/opportunities/${id}`, { description: 'a private description' });
    await ok('POST', `/opportunities/${id}/comments`, { kind: 'note', body: 'a private note' });
    const gone = await ok('POST', `/opportunities/${id}/comments`, { kind: 'note', body: 'a deleted note' });
    await ok('DELETE', `/opportunities/${id}/comments/${String(gone['id'])}`);
    await ok('POST', `/opportunities/${id}/comments`, { kind: 'message', body: `a private message @[product:${SEED_PRODUCT_101_ID}]` });
    await ok('POST', `/opportunities/${id}/events`, {
      name: 'a private event',
      description: 'an event text',
      allDay: false,
      startsAt: '2030-01-02T09:00:00.000Z',
      endsAt: '2030-01-02T10:00:00.000Z',
      timeZone: 'Europe/Warsaw',
      remindAt: null,
    });
    const moved = await transitionCrmOpportunity(h, id, 'qualified', CRM_ADMIN, 'a typed reason');
    expect(moved.statusCode, moved.body).toBe(200);
    return id;
  }

  /** Everything stored about an Opportunity, as one string. */
  async function stored(id: string): Promise<string> {
    const rows: unknown[] = await sql(`select * from "crm_opportunities" where "id" = ?`, [id]);
    for (const table of ['comments', 'events', 'references', 'status_history', 'value_changes']) {
      rows.push(...(await sql(`select * from "crm_opportunity_${table}" where "opportunity_id" = ?`, [id])));
    }
    rows.push(...(await sql(`select * from "audit_log_entries" where "object_id" = ?`, [id])));
    return JSON.stringify(rows);
  }
  const opportunity = async (id: string): Promise<{ title: string; description: string | null; version: number; updated_at: Date }> =>
    (await sql<{ title: string; description: string | null; version: number; updated_at: Date }>(`select * from "crm_opportunities" where "id" = ?`, [id]))[0]!;
  const audit = (action: string, objectId: string): Promise<Array<{ state_after: Record<string, unknown> }>> =>
    sql(`select "state_after" from "audit_log_entries" where "action" = ? and "object_id" = ?`, [action, objectId]);

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
  }, 90_000);

  afterAll(async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('removes every text from the opportunities of a person, and keeps the opportunity', async () => {
    const who = await person('anonymized');
    const id = await written(who.organizationId);
    const before = await opportunity(id);
    for (const text of TEXTS) expect(await stored(id), text).toContain(text);

    await announce(who);

    const left = await stored(id);
    for (const text of TEXTS) expect(left, text).not.toContain(text);
    const after = await opportunity(id);
    expect(after).toMatchObject({ title: 'Typed by hand', description: null, version: before.version + 1, updated_at: before.updated_at });
    expect(await sql(`select "id" from "crm_opportunity_comments" where "opportunity_id" = ?`, [id])).toEqual([]);
    expect(await sql(`select "id" from "crm_opportunity_references" where "opportunity_id" = ?`, [id])).toEqual([]);
    expect(await sql(`select "name", "description" from "crm_opportunity_events" where "opportunity_id" = ?`, [id])).toEqual([
      { name: expect.stringMatching(/^(Event|Wydarzenie)$/) as string, description: null },
    ]);
    const entries = await audit(PERSONAL, who.organizationId);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.state_after).toMatchObject({ opportunityCount: 1, changed: { notes_and_messages: 3 } });
    expectNoAuditValues(entries.map((entry) => ({ stateAfter: entry.state_after })), TEXTS);

    // The screens still read it.
    for (const path of ['', '/history', '/events', '/comments?kind=note']) {
      const response = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${id}${path}`, cookies: CRM_ADMIN });
      expect(response.statusCode, `${path}: ${response.body}`).toBe(200);
      for (const text of TEXTS) expect(response.body, `${path}: ${text}`).not.toContain(text);
    }

    // Again: nothing to do, no entry.
    await announce(who);
    expect((await opportunity(id)).version).toBe(after.version);
    expect(await audit(PERSONAL, who.organizationId)).toHaveLength(1);
  });

  it('leaves a company, a live person and a deleted one that can be restored alone', async () => {
    const company = await person('anonymized', false);
    const live = await person('live');
    const deleted = await person('deleted');
    const ids = await Promise.all([company, live, deleted].map((who) => written(who.organizationId)));
    for (const who of [company, live, deleted]) await announce(who);
    await reconcile();
    for (const id of ids) {
      const left = await stored(id);
      for (const text of TEXTS) expect(left, text).toContain(text);
    }
  });

  it('cuts an automatic title to the document number, in the change history too; one typed by hand stays', async () => {
    const who = await person('anonymized');
    const order = await seedCrmOrder(h.em(), { organizationId: who.organizationId });
    const { id } = await createCrmOpportunity(h, { organizationId: who.organizationId, title: `${order.businessId} — Jan Kowalski` });
    expect((await linkCrmOrder(h, id, order.id)).statusCode).toBe(201);
    await ok('PATCH', `/opportunities/${id}`, { title: `${order.businessId} — Jan Kowalski, chairs` });
    const byHand = await createCrmOpportunity(h, { organizationId: who.organizationId, title: `Chairs — ${order.businessId}` });

    await announce(who);

    expect((await opportunity(id)).title).toBe(order.businessId);
    expect(await stored(id)).not.toContain('Kowalski');
    expect((await opportunity(byHand.id)).title).toBe(`Chairs — ${order.businessId}`);
  });

  it('the daily pass does what the event missed; one Organization that fails does not stop the others', async () => {
    const people = [await person('anonymized'), await person('anonymized'), await person('anonymized')].sort((a, b) =>
      a.organizationId < b.organizationId ? -1 : 1,
    );
    const ids: string[] = [];
    for (const who of people) ids.push(await written(who.organizationId));
    const bus = h.container.resolve<{ run: (command: { objectId: string; action: string }, ...rest: unknown[]) => Promise<unknown> }>('commandBus');
    const run = bus.run.bind(bus);
    const spy = vi.spyOn(bus, 'run').mockImplementation((command, ...rest) =>
      command.action === PERSONAL && command.objectId === people[1]!.organizationId
        ? Promise.reject(new Error('broken'))
        : run(command, ...rest),
    );
    try {
      expect(await erasure().hasWork()).toBe(true);
      await reconcile();
    } finally {
      spy.mockRestore();
    }
    expect((await opportunity(ids[0]!)).description).toBeNull();
    expect((await opportunity(ids[1]!)).description).toBe('a private description');
    expect((await opportunity(ids[2]!)).description).toBeNull();
    await reconcile();
    expect((await opportunity(ids[1]!)).description).toBeNull();
  });

  it('an Organization that became a company while the pass ran keeps its texts', async () => {
    const who = await person('anonymized');
    const id = await written(who.organizationId);
    const bus = h.container.resolve<{ run: (command: { objectId: string; action: string }, ...rest: unknown[]) => Promise<unknown> }>('commandBus');
    const run = bus.run.bind(bus);
    // Between the pass's own look at the Organization and its Command.
    const spy = vi.spyOn(bus, 'run').mockImplementation(async (command, ...rest) => {
      if (command.action === PERSONAL) await sql(`update "organizations" set "is_personal" = false where "id" = ?`, [who.organizationId]);
      return run(command, ...rest);
    });
    try {
      await announce(who);
    } finally {
      spy.mockRestore();
    }
    expect((await opportunity(id)).description).toBe('a private description');
    expect(await audit(PERSONAL, who.organizationId)).toEqual([]);
  });

  it('an account anonymised while the module is off is done by the next pass', async () => {
    const who = await person('anonymized');
    const id = await written(who.organizationId);
    await withModuleOff('crm', 'deactivated', () => announce(who));
    expect((await opportunity(id)).description).toBe('a private description');
    await reconcile();
    expect((await opportunity(id)).description).toBeNull();
  });

  it('removes a customer’s own decline from a company’s opportunity, and nothing else there', async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    const decline = async (reason?: string): Promise<{ opportunityId: string }> => {
      const quote = await whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));
      const act = async (cookies: Record<string, string>, method: 'PATCH' | 'POST', url: string, body: Record<string, unknown>, version?: number) => {
        const response = await h.app.inject({
          method,
          url,
          cookies,
          payload: body,
          ...(version === undefined ? {} : { headers: { 'if-match': `"${version}"` } }),
        });
        expect(response.statusCode, response.body).toBe(200);
      };
      await act(CRM_ADMIN, 'PATCH', `/api/v1/admin/quote-requests/${quote.id}`, { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 7, agreedUnitPrice: 11 }] }, quote.version);
      const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${quote.id}`, cookies: CRM_CUSTOMER });
      const revision = (detail.json() as { data: { currentRevisionNumber: number } }).data.currentRevisionNumber;
      await act(CRM_CUSTOMER, 'POST', `/api/v1/quote-requests/${quote.id}/reject-revision`, { expectedRevisionNumber: revision, ...(reason ? { reason } : {}) });
      return vi.waitFor(async () => {
        const [row] = await sql<{ opportunity_id: string }>(
          `select "opportunity_id" from "crm_opportunity_status_history" where "cause_quote_request_id" = ? and "cause_trigger" = 'rejected'`,
          [quote.id],
        );
        expect(row).toBeDefined();
        return { opportunityId: row!.opportunity_id };
      }, { timeout: 10_000, interval: 50 });
    };
    const reasons = async (id: string): Promise<Array<string | null>> =>
      (await sql<{ reason: string | null }>(`select "reason" from "crm_opportunity_status_history" where "opportunity_id" = ? and "cause_trigger" = 'rejected'`, [id])).map((row) => row.reason);

    const { opportunityId } = await decline('my own words on a decline');
    const silent = await decline();
    const [sentence] = await reasons(silent.opportunityId);
    await ok('POST', `/opportunities/${opportunityId}/comments`, { kind: 'note', body: 'a private note' });
    expect(await stored(opportunityId)).toContain('my own words');

    const who = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
    await announce(who);
    expect(await reasons(opportunityId)).toEqual(['my own words on a decline']);

    await sql(`update "customer_accounts" set "anonymized_at" = now() where "id" = ?`, [TEST_CUSTOMER_ID]);
    try {
      // Who declined is on the quote: with Quote Requests off nothing is asked, and a later pass does it.
      await withModuleOff('quote_requests', 'deactivated', () => announce(who));
      expect(await reasons(opportunityId)).toEqual(['my own words on a decline']);
      await reconcile();
    } finally {
      await sql(`update "customer_accounts" set "anonymized_at" = null where "id" = ?`, [TEST_CUSTOMER_ID]);
    }
    expect(await reasons(opportunityId)).toEqual([null]);
    const left = await stored(opportunityId);
    expect(left).not.toContain('my own words');
    expect(left).toContain('a private note');
    expect(sentence).not.toBeNull();
    expect(await reasons(silent.opportunityId)).toEqual([sentence]);
    const entries = await audit(DECLINES, TEST_CUSTOMER_ID);
    expect(entries.map((entry) => entry.state_after)).toEqual([{ statusChangeCount: 1 }]);
  });
});
