import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { seedCartOrganization, type CartFixtureOrganization } from '../../helpers/cart-approval-roles.js';
import { CartAuditEntry } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — a cart sent for approval, approved, rejected by an approver and
 * rejected by a platform administrator is written by a Command. Over HTTP each
 * leaves exactly one audit-log entry about the cart, with the action, the state
 * codes and the actor the hand-written entry had:
 *
 *  - a buyer or an approver acting for themselves is `actorCustomerAccountId`,
 *    and the entry has no IP address or user agent (a customer-caused entry,
 *    `specs/conventions/audit-state.md` §7);
 *  - an operator acting as a buyer is `actorAdminUserId` with the buyer on
 *    `impersonatedCustomerAccountId`, as before, and the entry now carries the
 *    request's IP address and user agent;
 *  - a platform administrator is `actorAdminUserId`, and the entry now carries
 *    the request's IP address and user agent.
 *
 * The rejection reason stays on the cart and on its history row
 * (`cart_audit_entries`), never in the entry. A refused decision records
 * nothing.
 *
 * Every Organization and cart here is this file's own.
 */
const CHANNEL = { 'x-sales-channel': 'pl_retail' };
const USER_AGENT = 'cart-decision-commands-test';
const ADMIN = { b2b_session: 'stub-admin-session' };
const REASON = 'S2474-cart-reason over budget';

interface EntryColumns {
  action: string;
  actorAdminUserId: string | null;
  actorCustomerAccountId: string | null;
  impersonatedCustomerAccountId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  stateBefore: unknown;
  stateAfter: unknown;
}

describe('cart decisions run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  let org: CartFixtureOrganization;

  beforeAll(async () => {
    h = await setupBackendServer();
    org = await seedCartOrganization(h, {
      label: 'Issue 2474 decisions',
      approvalRequired: true,
      members: { BUYER: 'member', OTHER: 'member', IMPERSONATED: 'member', APPROVER: 'administrator' },
    });
  }, 60_000);

  afterAll(async () => {
    org?.release();
    await teardownBackendServer(h);
  });

  function call(cookies: Record<string, string>, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies,
      headers: { ...CHANNEL, 'user-agent': USER_AGENT, ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { payload } : {}),
    });
  }

  const as = (key: string) => ({ b2b_session: org.actors[key]!.cookie });

  async function submittedCart(cookies: Record<string, string>): Promise<string> {
    const add = await call(cookies, 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(add.statusCode, add.body).toBe(200);
    const cartId = (add.json() as { data: { id: string } }).data.id;
    const submit = await call(cookies, 'POST', '/api/v1/cart/submit-for-approval');
    expect(submit.statusCode, submit.body).toBe(200);
    return cartId;
  }

  async function entriesOf(cartId: string, action: string): Promise<EntryColumns[]> {
    const rows = await withSystemScope('#2474 test: read its cart entries', () =>
      h.em().fork().find(AuditLogEntry, { objectType: 'cart', objectId: cartId, action }),
    );
    return rows.map((row) => ({
      action: row.action,
      actorAdminUserId: row.actorAdminUserId ?? null,
      actorCustomerAccountId: row.actorCustomerAccountId ?? null,
      impersonatedCustomerAccountId: row.impersonatedCustomerAccountId ?? null,
      ipAddress: row.ipAddress ?? null,
      userAgent: row.userAgent ?? null,
      stateBefore: row.stateBefore ?? null,
      stateAfter: row.stateAfter ?? null,
    }));
  }

  async function historyOf(cartId: string): Promise<Array<{ action: string; reason: string | null }>> {
    const rows = await withSystemScope('#2474 test: read its cart history', () =>
      h.em().fork().find(CartAuditEntry, { cartId }, { orderBy: { occurredAt: 'asc' } }),
    );
    return rows.map((row) => ({ action: row.action, reason: row.reason ?? null }));
  }

  const customerEntry = (customerAccountId: string) => ({
    actorAdminUserId: null,
    actorCustomerAccountId: customerAccountId,
    impersonatedCustomerAccountId: null,
    ipAddress: null,
    userAgent: null,
  });

  it('a buyer submits and an approver rejects: one entry each, naming them, with no network details and no reason', async () => {
    const buyer = org.actors['BUYER']!;
    const approver = org.actors['APPROVER']!;
    const cartId = await submittedCart(as('BUYER'));

    const reject = await call(as('APPROVER'), 'POST', `/api/v1/organization/carts/${cartId}/reject`, { reason: REASON });
    expect(reject.statusCode, reject.body).toBe(200);

    expect(await entriesOf(cartId, 'cart.approval_submitted')).toEqual([
      { action: 'cart.approval_submitted', ...customerEntry(buyer.id), stateBefore: { state: 'not_required' }, stateAfter: { state: 'pending' } },
    ]);
    const rejected = await entriesOf(cartId, 'cart.approval_rejected');
    expect(rejected).toEqual([
      {
        action: 'cart.approval_rejected',
        ...customerEntry(approver.id),
        stateBefore: { state: 'pending' },
        stateAfter: { state: 'rejected_by_org_admin' },
      },
    ]);
    expect(JSON.stringify(rejected)).not.toContain('S2474-cart-reason');
    expect((await historyOf(cartId)).filter((row) => row.action.startsWith('approval_'))).toEqual([
      { action: 'approval_submitted', reason: null },
      { action: 'approval_rejected', reason: REASON },
    ]);
  });

  it('an approver approves: one entry naming the approver, with no network details', async () => {
    const approver = org.actors['APPROVER']!;
    const cartId = await submittedCart(as('OTHER'));

    const approve = await call(as('APPROVER'), 'POST', `/api/v1/organization/carts/${cartId}/approve`);
    expect(approve.statusCode, approve.body).toBe(200);

    expect(await entriesOf(cartId, 'cart.approval_approved')).toEqual([
      { action: 'cart.approval_approved', ...customerEntry(approver.id), stateBefore: { state: 'pending' }, stateAfter: { state: 'approved' } },
    ]);
    // A second decision on the cart is refused and records nothing.
    const again = await call(as('APPROVER'), 'POST', `/api/v1/organization/carts/${cartId}/approve`);
    expect(again.statusCode, again.body).toBe(422);
    expect(await entriesOf(cartId, 'cart.approval_approved')).toHaveLength(1);
  });

  it('an operator acting as a buyer submits: the operator and the buyer, with the request’s IP address and user agent', async () => {
    const impersonated = org.actors['IMPERSONATED']!;
    const session = await h.sessionService.createSession({
      kind: 'impersonation',
      customerAccountId: impersonated.id,
      impersonatorAdminUserId: TEST_ADMIN_ID,
    });
    const cartId = await submittedCart({ b2b_session: session.cookieValue });

    const [entry, ...rest] = await entriesOf(cartId, 'cart.approval_submitted');
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      actorAdminUserId: TEST_ADMIN_ID,
      actorCustomerAccountId: null,
      impersonatedCustomerAccountId: impersonated.id,
      userAgent: USER_AGENT,
      stateBefore: { state: 'not_required' },
      stateAfter: { state: 'pending' },
    });
    expect(entry?.ipAddress ?? null).not.toBeNull();
  });

  it('a platform administrator rejects: one entry naming the administrator, with the request’s IP address and user agent', async () => {
    const add = await call(as('BUYER'), 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(add.statusCode, add.body).toBe(200);
    const cartId = (add.json() as { data: { id: string } }).data.id;

    const reject = await call(ADMIN, 'POST', `/api/v1/admin/carts/${cartId}/reject`, { reason: REASON });
    expect(reject.statusCode, reject.body).toBe(200);

    const entries = await entriesOf(cartId, 'cart.admin_rejected');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorAdminUserId: TEST_ADMIN_ID,
      actorCustomerAccountId: null,
      impersonatedCustomerAccountId: null,
      userAgent: USER_AGENT,
      stateBefore: { state: 'active' },
      stateAfter: { state: 'rejected' },
    });
    expect(entries[0]?.ipAddress ?? null).not.toBeNull();
    expect(JSON.stringify(entries)).not.toContain('S2474-cart-reason');
    expect((await historyOf(cartId)).filter((row) => row.action === 'admin_rejected')).toEqual([
      { action: 'admin_rejected', reason: REASON },
    ]);

    // A cart already rejected is refused and records nothing more.
    const again = await call(ADMIN, 'POST', `/api/v1/admin/carts/${cartId}/reject`, { reason: REASON });
    expect(again.statusCode, again.body).toBe(422);
    expect(await entriesOf(cartId, 'cart.admin_rejected')).toHaveLength(1);
  });
});
