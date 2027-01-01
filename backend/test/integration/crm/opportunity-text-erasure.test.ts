import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, type CustomerAccountAnonymizedEventV1, type CustomerAccountReadPort } from '@endora-commerce/contracts';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { runErasuresWhileOff } from '../../helpers/erasure-while-off.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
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

const PERSONAL = 'crm.opportunity.erase_personal_texts';
const DECLINES = 'crm.opportunity.erase_decline_reasons';
/** Every text the administrators wrote; none may be left anywhere of an erased Opportunity. */
const TEXTS = ['a private description', 'an earlier description', 'a private note', 'a deleted note', 'a private message', 'a private event', 'an event text', 'a typed reason'];

/** Issue #3914 — the texts about an anonymised person, and the person's own decline, in the CRM. */
describe('crm — texts after an anonymisation', () => {
  let h: BackendServerHandle;

  const sql = async <T>(query: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(query, params)) as T[];
  /** The module's passes, as the platform runs them while it is off: its own daily job runs the same ones. */
  const reconcile = (): Promise<void> => withModuleOff('crm', 'deactivated', () => runErasuresWhileOff(h));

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

  /** Runs `change` between the erasure's own reads and its first Command. */
  async function beforePersonalErasure(change: () => Promise<unknown>, run: () => Promise<void>): Promise<void> {
    const bus = h.container.resolve<{ run: (command: { action: string }, ...rest: unknown[]) => Promise<unknown> }>('commandBus');
    const original = bus.run.bind(bus);
    let changed = false;
    const spy = vi.spyOn(bus, 'run').mockImplementation(async (command, ...rest) => {
      if (command.action === PERSONAL && !changed) {
        changed = true;
        await change();
      }
      return original(command, ...rest);
    });
    try {
      await run();
    } finally {
      spy.mockRestore();
    }
  }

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
    sql(`select "state_after" from "audit_log_entries" where "action" = ? and "object_id" = ? order by "acted_at"`, [action, objectId]);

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

  it('leaves an Organization without any account alone', async () => {
    const organizationId = await seedCrmOrganization(h.em(), 'nobody');
    await sql(`update "organizations" set "is_personal" = true, "tax_id" = null where "id" = ?`, [organizationId]);
    const { id } = await createCrmOpportunity(h, { organizationId, title: 'Nobody', description: 'a private description' });
    await reconcile();
    expect((await opportunity(id)).description).toBe('a private description');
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

  it('an opportunity that moved to another Organization while the pass ran keeps its texts', async () => {
    const who = await person('anonymized');
    const company = await person('live', false);
    const [moved, stays] = [await written(who.organizationId), await written(who.organizationId)];
    await beforePersonalErasure(() => sql(`update "crm_opportunities" set "organization_id" = ? where "id" = ?`, [company.organizationId, moved]), reconcile);
    expect((await opportunity(moved)).description).toBe('a private description');
    expect((await opportunity(stays)).description).toBeNull();
    const [mark] = await sql<{ v: number | null }>(`select "personal_texts_erased_version" as "v" from "crm_opportunities" where "id" = ?`, [moved]);
    expect(mark!.v).toBeNull();
  });

  it('refuses an edit form and an event dialog that were open during the erasure', async () => {
    const who = await person('anonymized');
    const id = await written(who.organizationId);
    const { version } = await opportunity(id);
    const list = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${id}/events`, cookies: CRM_ADMIN });
    const [event] = (list.json() as { data: Array<{ id: string; updatedAt: string }> }).data;
    const path = `${CRM_API}/opportunities/${id}/events/${event!.id}`;

    await announce(who);

    const form = await h.app.inject({
      method: 'PATCH', url: `${CRM_API}/opportunities/${id}`, cookies: CRM_ADMIN,
      headers: { 'if-match': `"${version}"` }, payload: { description: 'a private description' },
    });
    const dialog = await h.app.inject({
      method: 'PATCH', url: path, cookies: CRM_ADMIN,
      payload: { name: 'a private event', description: 'an event text', expectedUpdatedAt: event!.updatedAt },
    });
    for (const refused of [form, dialog]) {
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
    }
    const left = await stored(id);
    for (const text of TEXTS) expect(left, text).not.toContain(text);

    // Read again it can be saved; and without the field nothing is checked.
    const now = await sql<{ updated_at: Date }>(`select "updated_at" from "crm_opportunity_events" where "id" = ?`, [event!.id]);
    const saved = await h.app.inject({
      method: 'PATCH', url: path, cookies: CRM_ADMIN,
      payload: { name: 'Written afterwards', expectedUpdatedAt: new Date(now[0]!.updated_at).toISOString() },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    await ok('PATCH', `/opportunities/${id}/events/${event!.id}`, { description: 'afterwards too' });

    // Written afterwards on purpose: it stays.
    await ok('POST', `/opportunities/${id}/comments`, { kind: 'note', body: 'a later note' });
    await reconcile();
    expect(await stored(id)).toContain('Written afterwards');
    expect(await stored(id)).toContain('a later note');
  });

  it('a note or an event being saved and the erasure wait for each other', async () => {
    const who = await person('anonymized');
    const id = await written(who.organizationId);
    const [note] = await sql<{ id: string }>(`select "id" from "crm_opportunity_comments" where "opportunity_id" = ? and "kind" = 'note' and "deleted_at" is null`, [id]);
    const [event] = await sql<{ id: string }>(`select "id" from "crm_opportunity_events" where "opportunity_id" = ?`, [id]);
    const writes = [
      () => ok('POST', `/opportunities/${id}/comments`, { kind: 'note', body: 'x' }),
      () => ok('POST', `/opportunities/${id}/comments`, { kind: 'message', body: 'x' }),
      () => ok('PATCH', `/opportunities/${id}/comments/${note!.id}`, { body: 'y' }),
      () => ok('POST', `/opportunities/${id}/events`, {
        name: 'x', allDay: false, startsAt: '2030-01-02T09:00:00.000Z', endsAt: '2030-01-02T10:00:00.000Z', timeZone: 'Europe/Warsaw',
      }),
      () => ok('PATCH', `/opportunities/${id}/events/${event!.id}`, { name: 'y' }),
    ];
    for (const [index, write] of writes.entries()) {
      let finished = false;
      let writing: Promise<unknown> = Promise.resolve();
      // The lock the erasure takes on the Opportunity.
      await h.em().fork().transactional(async (tx) => {
        await tx.execute(`select 1 from "crm_opportunities" where "id" = ? for no key update`, [id]);
        writing = write().then(() => { finished = true; });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(finished, `write ${index}`).toBe(false);
      });
      await writing;
    }
  });

  it('takes the name of an event out of the reminders in the bell, archived ones too', async () => {
    const who = await person('anonymized');
    const id = await written(who.organizationId);
    const remind = (kind: string, archived: boolean) =>
      sql(
        `insert into "admin_notifications" ("id", "audience", "target_admin_user_id", "kind", "subject_type", "subject_id", "title", "title_message", "link_path", "archived_at", "created_at")
         values (?, 'admin_user', ?, ?, 'crm_opportunity', ?, 'Reminder: a private event, tomorrow', ?::jsonb, '/somewhere', ${archived ? 'now()' : 'null'}, now())`,
        [randomUUID(), TEST_ADMIN_ID, kind, id, JSON.stringify({ scope: 'crm', key: 'notifications.eventReminder.title', params: { name: 'a private event', when: 'tomorrow', number: '1' } })],
      );
    await remind('crm.opportunity.event_reminder', false);
    await remind('crm.opportunity.event_reminder', true);
    await remind('crm.opportunity.assigned', false);
    const entries = (kind: string) =>
      sql<{ title: string; title_message: { params: object }; link_path: string }>(`select * from "admin_notifications" where "subject_id" = ? and "kind" = ?`, [id, kind]);

    const plain = await createCrmOpportunity(h, { organizationId: who.organizationId, title: 'No event', description: 'a private description' });

    // The passes reach the bell while it is off, from the event too.
    await withModuleOff('admin_notifications', 'deactivated', () => announce(who));
    const marks = await sql<{ id: string; bell: boolean; done: number | null }>(
      `select "id", "personal_texts_in_bell" as "bell", "personal_texts_erased_version" as "done" from "crm_opportunities" where "organization_id" = ?`,
      [who.organizationId],
    );
    expect(new Map(marks.map((row) => [row.id, [row.bell, row.done]]))).toEqual(new Map([[id, [false, 1]], [plain.id, [false, 1]]]));
    expect((await opportunity(id)).description).toBeNull();
    const { version } = await opportunity(id);
    expect((await entries('crm.opportunity.event_reminder')).map((entry) => entry.title).join()).not.toContain('a private event');

    // What a run without the bell left: the opportunity done but for its reminders, its event deleted since.
    await sql(`update "admin_notifications" set "title" = 'Reminder: a private event, tomorrow' where "subject_id" = ? and "kind" = 'crm.opportunity.event_reminder'`, [id]);
    await sql(`update "crm_opportunities" set "personal_texts_in_bell" = true where "id" = ?`, [id]);
    await sql(`delete from "crm_opportunity_events" where "opportunity_id" = ?`, [id]);
    await withModuleOff('admin_notifications', 'deactivated', reconcile);
    expect((await opportunity(id)).version).toBe(version);
    const reworded = await entries('crm.opportunity.event_reminder');
    expect(reworded).toHaveLength(2);
    for (const entry of reworded) {
      expect(JSON.stringify(entry)).not.toContain('a private event');
      expect(entry.title).toMatch(/^Reminder of an event — opportunity /);
      expect(entry.link_path).toBe('/somewhere');
    }
    expect((await entries('crm.opportunity.assigned'))[0]!.title).toContain('a private event');
    expect((await audit(PERSONAL, who.organizationId)).at(-1)!.state_after).toEqual({ opportunityCount: 1, changed: { event_reminders: 2 } });
  });

  it('asks about the accounts of many Organizations in one read', async () => {
    const accounts = h.container.resolve<CustomerAccountReadPort>('customerAccountReadPort');
    for (let n = 0; n < 5; n += 1) await createCrmOpportunity(h, { organizationId: (await person('live')).organizationId, title: 'Live' });
    // What earlier tests left is done first.
    await reconcile();
    const spies = [
      vi.spyOn(accounts, 'listFullyAnonymizedOrganizations'),
      vi.spyOn(accounts, 'listByOrganization'),
      vi.spyOn(accounts, 'findById'),
    ];
    const redact = vi.spyOn(h.container.resolve<{ redact: (...args: unknown[]) => Promise<unknown> }>('auditRedactionService'), 'redact');
    try {
      await reconcile();
      // Every Organization of this database fits one page; none is due.
      expect(spies.map((spy) => spy.mock.calls.length)).toEqual([1, 0, 0]);
      expect(redact).not.toHaveBeenCalled();
    } finally {
      for (const spy of [...spies, redact]) spy.mockRestore();
    }
  });

  it('an Organization that became a company while the pass ran keeps its texts', async () => {
    const who = await person('anonymized');
    const id = await written(who.organizationId);
    await beforePersonalErasure(() => sql(`update "organizations" set "is_personal" = false where "id" = ?`, [who.organizationId]), () => announce(who));
    expect((await opportunity(id)).description).toBe('a private description');
    expect(await audit(PERSONAL, who.organizationId)).toEqual([]);
  });

  it('while the module is off: the daily job erases the anonymised customer’s texts, and nothing of a live one', async () => {
    const who = await person('anonymized');
    const live = await person('live');
    const [id, kept] = [await written(who.organizationId), await written(live.organizationId)];
    const before = await stored(kept);
    const otherEntries = async (): Promise<string> =>
      (await sql<{ n: string }>(`select count(*) as "n" from "audit_log_entries" where "action" not in (?, 'audit.redacted', 'tenant.escape_hatch')`, [PERSONAL]))[0]!.n;
    await withModuleOff('crm', 'deactivated', async () => {
      await announce(who);
      expect((await opportunity(id)).description).toBe('a private description');
      const entries = await otherEntries();
      await runErasuresWhileOff(h);
      expect(await otherEntries()).toBe(entries);
    });
    const left = await stored(id);
    for (const text of TEXTS) expect(left, text).not.toContain(text);
    expect(await stored(kept)).toBe(before);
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

    const authors = (id: string) =>
      sql<{ author: string | null; checked: boolean }>(
        `select "reason_author_account_id" as "author", "reason_author_checked" as "checked" from "crm_opportunity_status_history"
          where "opportunity_id" = ? and "cause_trigger" = 'rejected'`,
        [id],
      );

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
      // Who declined is on the quote, which the pass reaches while Quote Requests is off, too.
      await withModuleOff('quote_requests', 'deactivated', () => announce(who));
    } finally {
      await sql(`update "customer_accounts" set "anonymized_at" = null where "id" = ?`, [TEST_CUSTOMER_ID]);
    }
    expect(await reasons(opportunityId)).toEqual([null]);
    // Asked once: the answer is kept with the reason, and goes with it.
    expect(await authors(opportunityId)).toEqual([{ author: null, checked: true }]);
    expect(await authors(silent.opportunityId)).toEqual([{ author: null, checked: true }]);
    const left = await stored(opportunityId);
    expect(left).not.toContain('my own words');
    expect(left).toContain('a private note');
    expect(sentence).not.toBeNull();
    expect(await reasons(silent.opportunityId)).toEqual([sentence]);
    const entries = await audit(DECLINES, TEST_CUSTOMER_ID);
    expect(entries.map((entry) => entry.state_after)).toEqual([{ statusChangeCount: 1 }]);

    // One whose author has no record stays, and a live customer's is not asked about again.
    const unknown = await decline('words of nobody we know');
    // A quote that is not answered is asked about again, and its reason waits.
    const [link] = await sql<{ quote: string }>(
      `select "cause_quote_request_id" as "quote" from "crm_opportunity_status_history" where "opportunity_id" = ? and "cause_trigger" = 'rejected'`,
      [unknown.opportunityId],
    );
    const pointTo = (quoteId: string) =>
      sql(`update "crm_opportunity_status_history" set "cause_quote_request_id" = ? where "opportunity_id" = ? and "cause_trigger" = 'rejected'`, [quoteId, unknown.opportunityId]);
    await pointTo(randomUUID());
    await reconcile();
    expect(await authors(unknown.opportunityId)).toEqual([{ author: null, checked: false }]);
    // Nor does it turn CRM red on the modules screen: the run reached its end (issue #3966).
    const passes = h.container.resolve<{ standings(): Promise<ReadonlyMap<string, { completedAt: Date | null; failedAt: Date | null }>> }>('erasurePassRegistry');
    await sql(
      `insert into "module_registrations" ("module_id", "version", "state", "installed_at", "last_state_change_at") values ('crm', '1.0.0', 'installed', now(), now())`,
    );
    try {
      await reconcile();
      expect((await passes.standings()).get('crm')).toEqual({ completedAt: expect.any(Date), failedAt: null });
    } finally {
      await sql(`delete from "erasure_pass_runs" where "module_id" = 'crm'`);
      await sql(`delete from "module_registrations" where "module_id" = 'crm'`);
    }
    await pointTo(link!.quote);
    await reconcile();
    expect(await authors(unknown.opportunityId)).toEqual([{ author: TEST_CUSTOMER_ID, checked: true }]);
    await sql(`update "crm_opportunity_status_history" set "reason_author_account_id" = ? where "opportunity_id" = ? and "cause_trigger" = 'rejected'`, [
      randomUUID(),
      unknown.opportunityId,
    ]);
    await reconcile();
    expect(await reasons(unknown.opportunityId)).toEqual(['words of nobody we know']);
  });
});
