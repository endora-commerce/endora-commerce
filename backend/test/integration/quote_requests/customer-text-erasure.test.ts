import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, type CustomerAccountAnonymizedEventV1 } from '@endora-commerce/contracts';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { runErasuresWhileOff } from '../../helpers/erasure-while-off.js';
import { withModuleOff } from '../../helpers/off-state.js';
import {
  CustomerAccount,
  QuoteRequest,
  QuoteRequestItem,
  QuoteRequestRevision,
} from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';

interface Erasure {
  eraseForAccount(customerAccountId: string): Promise<void>;
}

const ACTION = 'quote_request.erase_customer_texts';
const UPDATED = new Date('2026-01-02T03:04:05.000Z');

/** Issue #3914 — the texts an anonymised customer wrote on quote requests. */
describe('quote_requests — the texts of an anonymised customer', () => {
  let h: BackendServerHandle;
  let organizationId: string;
  const accounts: string[] = [];
  const quotes: string[] = [];

  const sql = async <T>(query: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(query, params)) as T[];
  const erasure = (): Erasure => h.container.resolve<Erasure>('quoteRequestCustomerTextErasure');
  const list = (ids: readonly string[]): string => `{${ids.join(',')}}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    organizationId = await seedCrmOrganization(h.em(), `quote-texts-${randomUUID().slice(0, 8)}`);
  }, 90_000);

  afterAll(async () => {
    if (h) {
      await sql(`delete from "quote_requests" where "id" = any(?::uuid[])`, [list(quotes)]);
      await sql(`delete from "quote_request_customer_erasures" where "customer_account_id" = ?`, [TEST_CUSTOMER_ID]);
      await sql(`delete from "customer_accounts" where "id" = any(?::uuid[])`, [list(accounts)]);
    }
    await teardownBackendServer(h);
  });

  async function account(anonymized = true): Promise<string> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      email: `${randomUUID()}@quote-texts.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Quote',
      lastName: 'Texts',
      deletedAt: anonymized ? new Date() : null,
      anonymizedAt: anonymized ? new Date() : null,
    } as never);
    await em.persist(row).flush();
    accounts.push(row.id);
    return row.id;
  }

  interface Seed {
    readonly contact: string;
    readonly base?: string;
    readonly headerNote?: string | null;
    readonly lineNotes?: readonly (string | null)[];
    readonly reason?: string | null;
    readonly status?: 'Pending' | 'Canceled';
    readonly revisions?: ReadonlyArray<{ by: string | null; header: string | null; lines: readonly (string | null)[] }>;
    readonly events?: ReadonlyArray<{ type: string; by: string | null; payload: Record<string, unknown> }>;
  }

  async function quote(seed: Seed): Promise<string> {
    const em = h.em().fork();
    const row = em.create(QuoteRequest, {
      organizationId,
      customerAccountId: seed.contact,
      currency: 'PLN',
      status: seed.status ?? 'Pending',
      headerNote: seed.headerNote ?? null,
      cancellationReason: seed.reason ?? null,
      baseQuoteRequestId: seed.base ?? null,
      currentRevisionNumber: seed.revisions?.length ?? 0,
      updatedAt: UPDATED,
    } as never);
    await em.persist(row).flush();
    quotes.push(row.id);
    const line = { productId: SEED_PRODUCT_101_ID, productName: 'P', quantity: 1, lineCurrency: 'PLN' };
    for (const [position, lineNote] of (seed.lineNotes ?? []).entries()) {
      em.create(QuoteRequestItem, { ...line, quoteRequestId: row.id, lineNote, position, updatedAt: UPDATED } as never, { persist: true });
    }
    for (const [index, revision] of (seed.revisions ?? []).entries()) {
      em.create(
        QuoteRequestRevision,
        {
          quoteRequestId: row.id,
          revisionNumber: index + 1,
          createdByCustomerAccountId: revision.by,
          headerNoteSnapshot: revision.header,
          itemsSnapshot: revision.lines.map((lineNote) => ({ ...line, variantId: null, lineNote, agreedUnitPrice: 7 })),
        } as never,
        { persist: true },
      );
    }
    await em.flush();
    for (const event of seed.events ?? []) {
      await sql(
        `insert into "quote_request_events" ("id", "quote_request_id", "event_type", "actor_customer_account_id", "payload", "created_at")
         values (?, ?, ?, ?, ?::jsonb, now())`,
        [randomUUID(), row.id, event.type, event.by, JSON.stringify({ type: event.type, ...event.payload })],
      );
    }
    return row.id;
  }

  /** Every text the module holds of a request, and what must not move. */
  async function read(id: string) {
    const [row] = await sql<{ header_note: string | null; cancellation_reason: string | null; status: string; version: number; updated_at: Date }>(
      `select "header_note", "cancellation_reason", "status", "version", "updated_at" from "quote_requests" where "id" = ?`,
      [id],
    );
    const lines = await sql<{ line_note: string | null }>(
      `select "line_note" from "quote_request_items" where "quote_request_id" = ? order by "position"`,
      [id],
    );
    const revisions = await sql<{ header: string | null; items: Array<{ lineNote: string | null; agreedUnitPrice: number }> }>(
      `select "header_note_snapshot" as "header", "items_snapshot" as "items" from "quote_request_revisions" where "quote_request_id" = ? order by "revision_number"`,
      [id],
    );
    const events = await sql<{ payload: Record<string, unknown> }>(
      `select "payload" from "quote_request_events" where "quote_request_id" = ? order by "created_at", "event_type"`,
      [id],
    );
    return {
      ...row!,
      updated: new Date(row!.updated_at).toISOString(),
      lines: lines.map((line) => line.line_note),
      revisions: revisions.map((revision) => [revision.header, ...revision.items.map((item) => item.lineNote)]),
      prices: revisions.flatMap((revision) => revision.items.map((item) => item.agreedUnitPrice)),
      payloads: events.map((event) => event.payload),
    };
  }

  async function announce(customerAccountId: string): Promise<void> {
    const payload: CustomerAccountAnonymizedEventV1 = {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      customerAccountId,
      organizationId,
    };
    await h.eventBus.run(async () => {
      h.eventBus.emit(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT as never, payload as never);
    });
  }

  /** The module's pass, as the platform runs it while it is off: its own daily job runs the same one. */
  const reconcile = (): Promise<void> => withModuleOff('quote_requests', 'deactivated', () => runErasuresWhileOff(h));

  const audit = (customerAccountId: string) =>
    sql<{ state_after: Record<string, unknown> }>(
      `select "state_after" from "audit_log_entries" where "action" = ? and "object_id" = ?`,
      [ACTION, customerAccountId],
    );

  it('removes the person’s texts from the request, its revisions and its history, and leaves everyone else’s', async () => {
    const me = await account();
    const colleague = await account(false);
    const id = await quote({
      contact: me,
      status: 'Canceled',
      headerNote: 'operator header',
      lineNotes: ['my line, call 600 100 200', 'colleague line', 'operator line'],
      reason: 'my reason to decline',
      revisions: [
        { by: me, header: 'my header', lines: ['my line, call 600 100 200'] },
        { by: colleague, header: 'my header', lines: ['my line, call 600 100 200', 'colleague line'] },
        { by: null, header: 'operator header', lines: ['my line, call 600 100 200', 'colleague line', 'operator line'] },
      ],
      events: [
        { type: 'canceled', by: me, payload: { canceledBy: 'customer', reason: 'my reason to decline' } },
        { type: 'customer-rejected-revision', by: me, payload: { revisionNumber: 3, reason: 'my reason to decline' } },
        { type: 'note-added', by: null, payload: { note: 'operator note' } },
        { type: 'pdf-sent', by: null, payload: { recipients: ['me@example.test'], language: 'pl', message: 'operator message' } },
      ],
    });

    await announce(me);

    const after = await read(id);
    expect(after).toMatchObject({ header_note: 'operator header', cancellation_reason: null, status: 'Canceled', version: 1 });
    expect(after.updated).toBe(UPDATED.toISOString());
    expect(after.lines).toEqual([null, 'colleague line', 'operator line']);
    expect(after.revisions).toEqual([
      [null, null],
      [null, null, 'colleague line'],
      ['operator header', null, 'colleague line', 'operator line'],
    ]);
    expect(new Set(after.prices)).toEqual(new Set([7]));
    expect(after.payloads).toEqual(
      expect.arrayContaining([
        { type: 'canceled', canceledBy: 'customer', reason: null },
        { type: 'customer-rejected-revision', revisionNumber: 3, reason: null },
        { type: 'note-added', note: 'operator note' },
        { type: 'pdf-sent', recipients: [], language: 'pl', message: 'operator message' },
      ]),
    );
    const entries = await audit(me);
    expect(entries.map((entry) => entry.state_after)).toEqual([{ quoteRequestCount: 1, revisionCount: 3, historyEntryCount: 3 }]);
    expectNoAuditValues(entries.map((entry) => ({ stateAfter: entry.state_after })), ['my line', 'my header', 'my reason', 'me@example.test']);

    // A second run finds nothing: no version, no entry.
    await announce(me);
    expect((await read(id)).version).toBe(1);
    expect(await audit(me)).toHaveLength(1);
  });

  it('on a colleague’s request takes only what the person added; the PDF recipients and an operator’s reason stay', async () => {
    const me = await account();
    const colleague = await account(false);
    const id = await quote({
      contact: colleague,
      status: 'Canceled',
      headerNote: 'colleague header',
      lineNotes: ['mine'],
      reason: 'operator reason',
      revisions: [
        { by: colleague, header: 'colleague header', lines: [null] },
        { by: me, header: 'colleague header', lines: ['mine'] },
      ],
      events: [
        { type: 'canceled', by: null, payload: { canceledBy: 'admin', reason: 'operator reason' } },
        { type: 'pdf-sent', by: null, payload: { recipients: ['colleague@example.test'] } },
      ],
    });

    await announce(me);

    const after = await read(id);
    expect(after).toMatchObject({ header_note: 'colleague header', cancellation_reason: 'operator reason' });
    expect(after.lines).toEqual([null]);
    expect(after.revisions).toEqual([
      ['colleague header', null],
      ['colleague header', null],
    ]);
    expect(after.payloads).toContainEqual({ type: 'pdf-sent', recipients: ['colleague@example.test'] });
  });

  it('follows a text into the requests made from the person’s, whoever made them', async () => {
    const me = await account();
    const colleague = await account(false);
    const source = await quote({ contact: me, lineNotes: ['mine'], revisions: [{ by: me, header: null, lines: ['mine'] }] });
    const again = await quote({
      contact: colleague,
      base: source,
      headerNote: 'colleague header',
      lineNotes: ['mine'],
      revisions: [{ by: colleague, header: 'colleague header', lines: ['mine'] }],
    });

    await announce(me);

    expect((await read(source)).lines).toEqual([null]);
    expect(await read(again)).toMatchObject({ header_note: 'colleague header', lines: [null] });
  });

  it('the daily pass does the accounts anonymised earlier, once each, and no live one', async () => {
    const earlier = await account();
    const live = await account(false);
    const old = await quote({ contact: earlier, headerNote: 'before any revision was kept' });
    const kept = await quote({ contact: live, headerNote: 'live', revisions: [{ by: live, header: 'live', lines: [] }] });

    await reconcile();
    expect((await read(old)).header_note).toBeNull();
    expect((await read(kept)).header_note).toBe('live');

    // Recorded as done: what appears later under the same account is not looked at again…
    await sql(`update "quote_requests" set "header_note" = 'again' where "id" = ?`, [old]);
    await reconcile();
    expect((await read(old)).header_note).toBe('again');
    // …until the rules change.
    await sql(`update "quote_request_customer_erasures" set "rules_version" = 0 where "customer_account_id" = ?`, [earlier]);
    await reconcile();
    expect((await read(old)).header_note).toBeNull();
  });

  it('one account that fails does not stop the pass, and is taken up by the next one', async () => {
    const people = [await account(), await account(), await account()].sort();
    const ids: string[] = [];
    for (const me of people) ids.push(await quote({ contact: me, headerNote: 'mine', revisions: [{ by: me, header: 'mine', lines: [] }] }));
    const bus = h.container.resolve<{ run: (command: { action: string; objectId: string }, ...rest: unknown[]) => Promise<unknown> }>('commandBus');
    const run = bus.run.bind(bus);
    const spy = vi
      .spyOn(bus, 'run')
      .mockImplementation((command, ...rest) =>
        command.action === ACTION && command.objectId === people[1] ? Promise.reject(new Error('broken')) : run(command, ...rest),
      );
    const notes = async () => Promise.all(ids.map(async (id) => (await read(id)).header_note));
    try {
      await reconcile();
    } finally {
      spy.mockRestore();
    }
    expect(await notes()).toEqual([null, 'mine', null]);
    await reconcile();
    expect(await notes()).toEqual([null, null, null]);
  });

  it('an operator’s text that carries the person’s along goes with it', async () => {
    const me = await account();
    const id = await quote({
      contact: me,
      headerNote: 'call 600 100 200 (called back)',
      lineNotes: ['reworded'],
      revisions: [
        { by: me, header: 'call 600 100 200', lines: ['mine'] },
        { by: null, header: 'call 600 100 200 (called back)', lines: ['reworded'] },
      ],
    });
    await announce(me);
    expect(await read(id)).toMatchObject({ header_note: null, lines: ['reworded'], revisions: [[null, null], [null, 'reworded']] });
  });

  it('while the module is off: the daily job erases the anonymised customer’s texts, and nothing of a live one', async () => {
    const me = await account();
    const live = await account(false);
    const kept = await quote({ contact: live, headerNote: 'live', revisions: [{ by: live, header: 'live', lines: [] }] });
    const untouched = JSON.stringify(await sql(`select * from "quote_requests" where "id" = ?`, [kept]));
    const id = await quote({ contact: me, headerNote: 'mine', revisions: [{ by: me, header: 'mine', lines: [] }] });
    // An account without a record says nothing of itself: its request stays as it is, a colleague's revision on it too.
    const vanished = randomUUID();
    const [unknown, colleagues] = [
      await quote({ contact: vanished, headerNote: 'vanished', revisions: [{ by: vanished, header: 'vanished', lines: [] }] }),
      await quote({ contact: live, headerNote: 'by one', revisions: [{ by: vanished, header: 'by one', lines: [] }] }),
    ];
    await withModuleOff('quote_requests', 'deactivated', async () => {
      await announce(me);
      expect((await read(id)).header_note).toBe('mine');
      await runErasuresWhileOff(h);
    });
    expect((await read(id)).header_note).toBeNull();
    expect([(await read(unknown)).header_note, (await read(colleagues)).header_note]).toEqual(['vanished', 'by one']);
    expect(JSON.stringify(await sql(`select * from "quote_requests" where "id" = ?`, [kept]))).toBe(untouched);
    expect(await audit(live)).toEqual([]);
  });

  it('erases the older audit entries’ texts and keeps their codes', async () => {
    const me = await account();
    const id = await quote({ contact: me, headerNote: 'mine', revisions: [{ by: me, header: 'mine', lines: [] }] });
    await sql(
      `insert into "audit_log_entries" ("id", "action", "object_type", "object_id", "state_after", "acted_at")
       values (?, 'quote_request.respond_to_revision', 'quote_request', ?, ?::jsonb, now())`,
      [randomUUID(), id, JSON.stringify({ decision: 'reject', status: 'Canceled', revisionNumber: 2, reason: 'mine as well' })],
    );
    await announce(me);
    const [entry] = await sql<{ state_after: Record<string, unknown> }>(
      `select "state_after" from "audit_log_entries" where "object_id" = ? and "action" = 'quote_request.respond_to_revision'`,
      [id],
    );
    expect(entry!.state_after).toMatchObject({ decision: 'reject', status: 'Canceled', revisionNumber: 2 });
    expectNoAuditValues([{ stateAfter: entry!.state_after }], ['mine as well']);
  });

  it('takes what the storefront really writes: a submitted request, answered with a reason', async () => {
    const customer = { cookies: { b2b_session: 'stub-customer-session' } };
    const created = await h.app.inject({
      ...customer,
      method: 'POST',
      url: '/api/v1/quote-requests',
      payload: { headerNote: 'real header', items: [{ productId: SEED_PRODUCT_101_ID, quantity: 50, desiredUnitPrice: 8, lineNote: 'real line' }] },
    });
    const { id, version } = (created.json() as { data: { id: string; version: number } }).data;
    quotes.push(id);
    const modified = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${id}`,
      cookies: { b2b_session: 'stub-admin-session' },
      headers: { 'if-match': `"${version}"` },
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 50, agreedUnitPrice: 12 }] },
    });
    expect(modified.statusCode).toBe(200);
    const { currentRevisionNumber } = (modified.json() as { data: { currentRevisionNumber: number } }).data;
    const rejected = await h.app.inject({
      ...customer,
      method: 'POST',
      url: `/api/v1/quote-requests/${id}/reject-revision`,
      payload: { expectedRevisionNumber: currentRevisionNumber, reason: 'real reason' },
    });
    expect(rejected.statusCode).toBe(200);

    await erasure().eraseForAccount(TEST_CUSTOMER_ID);

    const detail = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/quote-requests/${id}`,
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.body).not.toMatch(/real (header|line|reason)/);
    expect(JSON.stringify(await read(id))).not.toMatch(/real (header|line|reason)/);
    const history = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/quote-requests/${id}/history`,
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(history.statusCode).toBe(200);
    expect(history.body).not.toMatch(/real (header|line|reason)/);
  });
});
