import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  QUOTE_REQUEST_HOOKABLE_ACTIONS,
  defineModuleErrorCodes,
  type AdminCreateQuoteRequest,
  type QuoteRequestCommandPort,
} from '@endora-commerce/contracts';
import { CommandBus, CommandHookRefusal, type CommandHookEntry } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { ADMIN_COOKIES, OTHER_TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { AdminRole, AdminUser, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { seedOtherTestOrganization } from '../../helpers/seed-organizations.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { offeredWebhookEventTypes, readAtEmit } from '../../helpers/webhook-deliveries.js';
import { acceptedQuoteRequest, checkOutBasket, convertQuoteRequestToCart, whenOrderCreatedSettled } from '../../helpers/quote-conversion.js';
import { manifest } from '../../../../packages/modules/quote_requests/src/manifest.js';
import { QUOTE_REQUESTS_SETTING_CODES } from '../../../../packages/modules/quote_requests/src/manifest.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const QR = '/api/v1/admin/quote-requests';
const SUPERSEDED_EVENT = 'rfq.superseded.v1';
const ACME = defineModuleErrorCodes(['TEST_VETO']);

interface Row {
  status: string;
  superseded_at: Date | null;
  version: number;
  awaiting_customer_revision_acceptance: boolean;
  organization_id: string;
  shared_with_customer: boolean;
}

/**
 * `specs/219-quote-base-document/` T028 (FR-014, FR-051, FR-055 – FR-059, SC-006) — sharing a derived
 * quote B whose choice is *close* supersedes its open base A, in the same write as the share; a closed A
 * only keeps the link. Every path is the operator's route; a status the route cannot reach on its own
 * (an awaiting revision, a passed validity, an Organization merge half-way) is written by hand.
 */
describe('sharing a derived quote closes its base', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  /** A representative who reaches the test Organization only; the other one is a colleague's. */
  const REP_SESSION = `stub-219-share-rep-${stamp}`;
  const REP = { b2b_session: REP_SESSION };

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;
  const row = async (id: string): Promise<Row> =>
    (
      await sql<Row[]>(
        `select "status", "superseded_at", "version", "awaiting_customer_revision_acceptance", "organization_id", "shared_with_customer"
           from "quote_requests" where "id" = ?`,
        [id],
      )
    )[0]!;
  /** What a shared B records its share did to A: `close` only when it closed A (fix round 3). */
  const outcomeOf = async (id: string) =>
    (await sql<Array<{ base_quote_on_share: string | null }>>(`select "base_quote_on_share" from "quote_requests" where "id" = ?`, [id]))[0]!
      .base_quote_on_share;
  const eventsOf = (id: string, type: string) =>
    sql<Array<{ payload: Record<string, unknown>; actor_admin_user_id: string | null }>>(
      `select "payload", "actor_admin_user_id" from "quote_request_events" where "quote_request_id" = ? and "event_type" = ?`,
      [id, type],
    );
  const notificationsOf = async (id: string) =>
    (await sql<Array<{ n: number }>>(`select count(*)::int as "n" from "quote_request_notifications" where "quote_request_id" = ?`, [id]))[0]!.n;

  async function createA(): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 4, agreedUnitPrice: 12.5 }],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }
  const bodyFor = async (base: string, extra: Record<string, unknown> = {}) => {
    const [line] = await sql<Array<{ id: string }>>(`select "id" from "quote_request_items" where "quote_request_id" = ? order by "position"`, [base]);
    return {
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      baseQuoteRequestId: base,
      items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 11, ...(line ? { baseLineId: line.id } : {}) }],
      ...extra,
    };
  };
  async function deriveB(base: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url: QR, cookies: ADMIN, payload: await bodyFor(base, extra) });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }
  const share = (id: string, confirmedBaseQuoteStatus?: string, cookies = ADMIN) =>
    h.app.inject({
      method: 'POST',
      url: `${QR}/${id}/share`,
      cookies,
      payload: confirmedBaseQuoteStatus === undefined ? {} : { confirmedBaseQuoteStatus },
    });
  /** Share `b` and collect every `rfq.superseded.v1` dispatched for it, each with A's status read at that moment. */
  async function shareObserved(b: string, confirmed?: string) {
    const { result, reads } = await readAtEmit(h, SUPERSEDED_EVENT, async (payload) => ({ payload, status: (await row(String(payload['rfqId']))).status }), () =>
      share(b, confirmed),
    );
    return { res: result, announced: reads.filter((read) => read.payload['supersededByRfqId'] === b) };
  }
  const expectSuperseded = async (a: string, b: string, versionBefore: number) => {
    const after = await row(a);
    expect(after).toMatchObject({ status: 'Superseded', awaiting_customer_revision_acceptance: false, version: versionBefore + 1 });
    expect(after.superseded_at).not.toBeNull();
    const entries = await eventsOf(a, 'superseded');
    expect(entries.map((entry) => entry.payload)).toEqual([{ type: 'superseded', supersededByRfqId: b }]);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedOtherTestOrganization(h.em().fork());
    const em = h.orm.em.fork();
    let role = await em.findOne(AdminRole, { code: 'sales_representative' });
    const grants = ['rfqs:handle', 'customers:read'];
    if (!role) role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: grants });
    else role.permissions = Array.from(new Set([...role.permissions, ...grants]));
    await em.persist(role).flush();
    const user = (label: string) =>
      em.create(AdminUser, { email: `219-share-${label}-${stamp}@scope.local`, passwordHash: 'x'.repeat(60), adminRoleId: role.id, firstName: '219', lastName: label });
    const rep = user('rep');
    const colleague = user('colleague');
    await em.persist([rep, colleague]).flush();
    await em
      .persist([
        em.create(OrganizationSalesRepAssignment, { organizationId: TEST_ORGANIZATION_ID, adminUserId: rep.id }),
        em.create(OrganizationSalesRepAssignment, { organizationId: OTHER_TEST_ORGANIZATION_ID, adminUserId: colleague.id }),
      ])
      .flush();
    ADMIN_COOKIES[REP_SESSION] = { adminUserId: rep.id };
  }, 120_000);
  afterAll(async () => {
    delete ADMIN_COOKIES[REP_SESSION];
    await teardownBackendServer(h);
  });

  describe('each open status of A closes', () => {
    it.each([
      ['an unshared operator draft (closes unseen)', async (a: string) => a, 'Created from admin'],
      ['a shared operator quote', async (a: string) => (await share(a), a), 'Created from admin'],
      [
        'a revision awaiting the customer',
        async (a: string) => {
          await share(a);
          await sql(`update "quote_requests" set "status" = 'Pending', "awaiting_customer_revision_acceptance" = true where "id" = ?`, [a]);
          return a;
        },
        'Pending',
      ],
      [
        'a passed validity date',
        async (a: string) => {
          await share(a);
          await sql(`update "quote_requests" set "expires_at" = now() - interval '2 days' where "id" = ?`, [a]);
          return a;
        },
        'Created from admin',
      ],
    ] as const)('%s', async (_name, prepare, confirmed) => {
      const a = await prepare(await createA());
      const b = await deriveB(a);
      const before = await row(a);
      const notified = await notificationsOf(a);
      const { res, announced } = await shareObserved(b, confirmed);
      expect(res.statusCode, res.body).toBe(200);
      await expectSuperseded(a, b, before.version);
      expect((await row(b)).shared_with_customer).toBe(true);
      // Once, after commit: the status read at dispatch is already the closed one.
      expect(announced).toHaveLength(1);
      expect(announced[0]!.payload).toMatchObject({ rfqId: a, supersededByRfqId: b, organizationId: TEST_ORGANIZATION_ID });
      expect(announced[0]!.status).toBe('Superseded');
      // No notification about A (Q11); B's `prepared` is the only one.
      expect(await notificationsOf(a)).toBe(notified);
    });

    it('an accepted A is refused unless the confirmation showed it accepted, then closed when confirmed', async () => {
      const a = await createA();
      const b = await deriveB(a);
      await share(a);
      await sql(`update "quote_requests" set "status" = 'Approved', "approved_at" = now() where "id" = ?`, [a]);
      const before = await row(a);
      for (const confirmed of [undefined, 'Created from admin', 'Pending']) {
        const res = await share(b, confirmed);
        expect(res.statusCode, res.body).toBe(409);
        expect((res.json() as { error: { code: string; details?: unknown } }).error).toMatchObject({
          code: 'RFQ_BASE_QUOTE_ACCEPTED',
          details: { status: 'Approved' },
        });
        expect(await row(a)).toEqual(before);
        expect((await row(b)).shared_with_customer).toBe(false);
      }
      const confirmed = await share(b, 'Approved');
      expect(confirmed.statusCode, confirmed.body).toBe(200);
      await expectSuperseded(a, b, before.version);
    });
  });

  it.each(['Canceled', 'Expired', 'Completed'] as const)('a base closed as %s after B was made only keeps the link', async (status) => {
    const a = await createA();
    const b = await deriveB(a);
    await sql(`update "quote_requests" set "status" = ? where "id" = ?`, [status, a]);
    const before = await row(a);
    const { res, announced } = await shareObserved(b);
    expect(res.statusCode, res.body).toBe(200);
    expect(await row(a)).toEqual(before);
    expect(announced).toEqual([]);
    expect((res.json() as { data: { baseQuote: { id: string } | null } }).data.baseQuote?.id).toBe(a);
    expect(await outcomeOf(b)).toBeNull();
  });

  it('keep open leaves A alone; discarding B leaves A alone', async () => {
    const a = await createA();
    const kept = await deriveB(a, { baseQuoteOnShare: 'keep_open' });
    const before = await row(a);
    const shared = await share(kept);
    expect(shared.statusCode, shared.body).toBe(200);
    expect(await row(a)).toEqual(before);
    expect(await outcomeOf(kept)).toBe('keep_open');

    const discarded = await deriveB(a);
    const cancel = await h.app.inject({ method: 'POST', url: `${QR}/${discarded}/cancel`, cookies: ADMIN, payload: {} });
    expect(cancel.statusCode, cancel.body).toBe(200);
    expect(await row(a)).toEqual(before);
  });

  it('B then C, both set to close: B closes A, C only links', async () => {
    const a = await createA();
    const b = await deriveB(a);
    const c = await deriveB(a);
    const before = await row(a);
    expect((await share(b)).statusCode).toBe(200);
    await expectSuperseded(a, b, before.version);
    const closed = await row(a);
    const { res, announced } = await shareObserved(c);
    expect(res.statusCode, res.body).toBe(200);
    expect(await row(a)).toEqual(closed);
    expect(announced).toEqual([]);
    // B records that its share closed A; C, set to close too, records that it closed nothing.
    expect(await outcomeOf(b)).toBe('close');
    expect(await outcomeOf(c)).toBeNull();
  });

  it('a refused share changes nothing of A', async () => {
    const a = await createA();
    const b = await deriveB(a, {}, );
    // An unpriced line refuses the share (`specs/192-…`).
    await sql(`update "quote_request_items" set "agreed_unit_price" = null where "quote_request_id" = ?`, [b]);
    const before = await row(a);
    const res = await share(b);
    expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
    expect(await row(a)).toEqual(before);
    expect(await eventsOf(a, 'superseded')).toEqual([]);
  });

  it('a share vetoed by a hook changes nothing of A, and announces nothing', async () => {
    const adminDeps = (h.container.resolve('quoteRequests') as { handle(): { adminService: { deps: { commandBus: unknown } } } }).handle()
      .adminService.deps;
    const original = adminDeps.commandBus;
    const entry: CommandHookEntry = {
      id: 'veto',
      on: QUOTE_REQUEST_HOOKABLE_ACTIONS.share,
      phase: 'beforeCommit',
      handler: async () => {
        throw new CommandHookRefusal(409, ACME.TEST_VETO, 'Vetoed.', {});
      },
    };
    const registry = sealedCommandHookRegistry({
      hookableActions: (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'quote_requests', ...declaration })),
      moduleDependencies: { acme_approvals: ['quote_requests'] },
      hooks: [{ moduleId: 'acme_approvals', entries: [entry] }],
      isPresent: () => true,
    });
    const bus = new EventBus();
    const seen: unknown[] = [];
    bus.on(SUPERSEDED_EVENT as never, (payload: unknown) => void seen.push(payload));
    adminDeps.commandBus = new CommandBus(h.orm, h.auditLogService, bus, { hooks: registry });
    try {
      const a = await createA();
      const b = await deriveB(a);
      const before = await row(a);
      const res = await share(b);
      expect(res.statusCode, res.body).toBe(409);
      expect(await row(a)).toEqual(before);
      expect((await row(b)).shared_with_customer).toBe(false);
      expect(await eventsOf(a, 'superseded')).toEqual([]);
      expect(seen).toEqual([]);
    } finally {
      adminDeps.commandBus = original;
    }
  });

  it('an order already naming an Approved A counts as completed: A is not superseded', async () => {
    const accepted = await acceptedQuoteRequest(h, { quantity: 2, agreedUnitPrice: 10 });
    await sql(`update "stock_levels" set "on_hand" = 100000 where "product_id" = ?`, [SEED_PRODUCT_101_ID]);
    await convertQuoteRequestToCart(h, accepted.id);
    await whenOrderCreatedSettled(h, () => checkOutBasket(h));
    // The completion reactor has not run yet, as far as the status says.
    await sql(`update "quote_requests" set "status" = 'Approved', "completed_at" = null where "id" = ?`, [accepted.id]);
    const b = await deriveB(accepted.id, { baseQuoteOnShare: 'close' });
    const before = await row(accepted.id);
    const { res, announced } = await shareObserved(b, 'Approved');
    expect(res.statusCode, res.body).toBe(200);
    expect(await row(accepted.id)).toEqual(before);
    expect(announced).toEqual([]);
    expect(await outcomeOf(b)).toBeNull();
  });

  it('the closure is not offered to webhooks', async () => {
    expect((await offeredWebhookEventTypes(h)).map((descriptor) => descriptor.eventType)).not.toContain(SUPERSEDED_EVENT);
  });

  it('works with CRM off', async () => {
    const a = await createA();
    const b = await deriveB(a);
    const before = await row(a);
    await withModuleOff('crm', 'deactivated', async () => {
      expect((await share(b)).statusCode).toBe(200);
    });
    await expectSuperseded(a, b, before.version);
  });

  describe('a base out of reach', () => {
    const port = () => h.container.resolve<QuoteRequestCommandPort>('quoteRequestCommandPort');
    const channelOf = async (id: string) =>
      (await sql<Array<{ sales_channel_id: string }>>(`select "sales_channel_id" from "quote_requests" where "id" = ?`, [id]))[0]!.sales_channel_id;

    /** B created through the command port, and B linked by hand as a backfill would. */
    const kinds = {
      'the command port': async (a: string) => {
        const body = (await bodyFor(a, { baseQuoteOnShare: 'close', salesChannelId: await channelOf(a) })) as AdminCreateQuoteRequest;
        return (await withSystemScope('219 T028: a worker derives a quote', () => port().create(body))).id;
      },
      'a backfilled link': async (a: string) => {
        const b = await createA();
        await sql(`update "quote_requests" set "base_quote_request_id" = ?, "base_quote_on_share" = 'close' where "id" = ?`, [a, b]);
        return b;
      },
    } as const;

    it.each(Object.keys(kinds) as Array<keyof typeof kinds>)('%s: in one Organization, the share closes A', async (kind) => {
      const a = await createA();
      const b = await kinds[kind](a);
      const before = await row(a);
      expect((await share(b)).statusCode).toBe(200);
      await expectSuperseded(a, b, before.version);
    });

    it.each(Object.keys(kinds) as Array<keyof typeof kinds>)(
      '%s: A moved to another Organization stays Approved; nothing about A is said',
      async (kind) => {
        const a = await createA();
        const b = await kinds[kind](a);
        await share(a);
        const number = (await sql<Array<{ business_id: string }>>(`select "business_id" from "quote_requests" where "id" = ?`, [a]))[0]!.business_id;
        await sql(`update "quote_requests" set "status" = 'Approved', "approved_at" = now(), "organization_id" = ? where "id" = ?`, [
          OTHER_TEST_ORGANIZATION_ID,
          a,
        ]);
        try {
          const before = await row(a);
          // Whatever the confirmation sent: an unconfirmed acceptance is not refused, since it is not told.
          const res = await share(b, 'Created from admin', REP);
          expect(res.statusCode, res.body).toBe(200);
          expect(await row(a)).toEqual(before);
          const history = await h.app.inject({ method: 'GET', url: `${QR}/${b}/history`, cookies: REP });
          for (const body of [res.body, history.body]) {
            expect(body).not.toContain(a);
            expect(body).not.toContain(`"${number}"`);
            expect(body).not.toContain('"Approved"');
          }
          expect((res.json() as { data: { baseQuoteOnShare: unknown } }).data.baseQuoteOnShare).toBeNull();
        } finally {
          await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [TEST_ORGANIZATION_ID, a]);
        }
      },
    );

    it('an Organization merge half-way: A and B in two Organizations, a platform administrator reaching both — link only', async () => {
      const a = await createA();
      const b = await deriveB(a);
      // The merge moves quotes in batches: A has moved, B not yet.
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [OTHER_TEST_ORGANIZATION_ID, a]);
      try {
        const before = await row(a);
        const res = await share(b);
        expect(res.statusCode, res.body).toBe(200);
        expect(await row(a)).toEqual(before);
        expect(await eventsOf(a, 'superseded')).toEqual([]);
      } finally {
        await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [TEST_ORGANIZATION_ID, a]);
      }
    });
  });

  // Review note: *keep open* is recorded only where the share could have closed A, so B's audit entry
  // tells a reader nothing of an A they may not see. Control: the same-Organization case above
  // ('keep open leaves A alone…') stores `keep_open`.
  it.each([
    ['in another Organization, reached by a platform administrator (a merge half-way)', ADMIN],
    ['out of the representative\'s reach', REP],
  ] as const)('keep open over an open A %s records nothing about A', async (_name, cookies) => {
    const a = await createA();
    const b = await deriveB(a, { baseQuoteOnShare: 'keep_open' });
    await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [OTHER_TEST_ORGANIZATION_ID, a]);
    try {
      const res = await share(b, undefined, cookies);
      expect(res.statusCode, res.body).toBe(200);
      expect(await outcomeOf(b)).toBeNull();
      const audit = await sql<Array<{ state_after: Record<string, unknown> }>>(
        `select "state_after" from "audit_log_entries" where "object_id" = ? and "action" = 'quote_request.share'`,
        [b],
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]!.state_after).toMatchObject({ sharedWithCustomer: true, baseQuoteOnShare: null });
    } finally {
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [TEST_ORGANIZATION_ID, a]);
    }
  });

  describe('final', () => {
    it('cancelling, rejecting or expiring B leaves A Superseded; neither audit entry offers an undo', async () => {
      await h.settings.adminService.setValueForAllChannels(QUOTE_REQUESTS_SETTING_CODES.EXPIRY_DAYS, 14, null, { actorAdminUserId: null });
      for (const end of ['reject', 'expire', 'cancel'] as const) {
        const a = await createA();
        const b = await deriveB(a);
        expect((await share(b)).statusCode).toBe(200);
        const closed = await row(a);
        expect(closed.status).toBe('Superseded');
        if (end === 'reject') {
          const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${b}`, cookies: CUSTOMER });
          const revision = (detail.json() as { data: { currentRevisionNumber: number } }).data.currentRevisionNumber;
          const res = await h.app.inject({
            method: 'POST',
            url: `/api/v1/quote-requests/${b}/reject-revision`,
            cookies: CUSTOMER,
            payload: { expectedRevisionNumber: revision },
          });
          expect(res.statusCode, res.body).toBe(200);
        } else if (end === 'expire') {
          const longAgo = new Date(Date.now() - 400 * 86_400_000);
          await sql(`update "quote_requests" set "updated_at" = ?, "expires_at" = ? where "id" = ?`, [longAgo, longAgo, b]);
          await sql(`update "quote_request_events" set "created_at" = ? where "quote_request_id" = ?`, [longAgo, b]);
          const worker = (
            h.container.cradle as unknown as { quoteRequests: { handle(): { expiryWorker: { sweep(): Promise<unknown> } } } }
          ).quoteRequests.handle().expiryWorker;
          await worker.sweep();
          expect((await row(b)).status).toBe('Expired');
        } else {
          // B is shared: an operator cancels it.
          const res = await h.app.inject({ method: 'POST', url: `${QR}/${b}/cancel`, cookies: ADMIN, payload: {} });
          expect(res.statusCode, res.body).toBe(200);
        }
        expect(await row(a)).toEqual(closed);
        const audits = await sql<Array<{ action: string; object_id: string }>>(
          `select "action", "object_id" from "audit_log_entries" where "object_id" in (?, ?) and "action" in ('quote_request.share', 'quote_request.supersede')
            order by "action"`,
          [a, b],
        );
        expect(audits).toEqual([
          { action: 'quote_request.share', object_id: b },
          { action: 'quote_request.supersede', object_id: a },
        ]);
      }
    });
  });

  it('an unknown confirmed status is refused by the body schema', async () => {
    const res = await share(randomUUID(), 'Nonsense');
    expect(res.statusCode).toBe(400);
  });
});
