import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, orgCartDetailViewResponseSchema } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  seedCartOrganization,
  type CartFixtureActor,
  type CartFixtureOrganization,
} from '../../helpers/cart-approval-roles.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';

/**
 * Issue #619 — the cart-approval flow, end to end over HTTP.
 *
 * Two defects stopped an Organization that requires cart approval from ordering
 * at all:
 *
 *  1. a member's submit answered `pending` and stored nothing, because the
 *     service flushed an entity manager the cart had not been loaded into;
 *  2. the Organization administrator's list, detail, approve and reject read
 *     `Cart` — a `@CustomerScoped` entity — under their own customer context,
 *     so a member's cart was invisible to them and answered 404.
 *
 * Every assertion about a write reads the **stored** row, never only the
 * reply: the reply of defect 1 was the in-memory object, and was right.
 *
 * The fixture owns both Organizations, so the roles it maps are nobody else's:
 * Org A's members need approval, and it has two of them, an administrator and
 * an approver who is not one; Org B is a foreign Organization with an
 * administrator of its own, who must see none of Org A's carts (Principle XI —
 * 404, never 403). Since `specs/170-organization-roles/` the policy switch is
 * gone; a role gaining `carts.order_without_approval` resets pending carts,
 * which `cart-approval-role-cascade.test.ts` covers.
 */

const CHANNEL = { 'x-sales-channel': 'pl_retail' };

/**
 * Issue #657 — `GET /api/v1/organization/carts/:id` is described by
 * `orgCartDetailViewResponseSchema`, in every state the cart passes through
 * here: a key the route answers that the contract does not declare, or one it
 * declares that the route does not answer, reds the read.
 */
const strictDetail = deepStrict(orgCartDetailViewResponseSchema);

interface CartRow {
  status: string;
  approval_status: string;
  submitted_for_approval_at: Date | null;
  approved_at: Date | null;
  approved_by_customer_account_id: string | null;
  rejected_at: Date | null;
  rejected_reason: string | null;
}

describe('cart approval, end to end (issue #619)', () => {
  let h: BackendServerHandle;
  // `specs/170-organization-roles/` WP-04 — "requires approval" is the role's
  // (`carts.order_without_approval`), so Org A's *Member* role is mapped as M2
  // maps an approval-requiring Organization; "may approve" is `carts.approve`,
  // which an administrator holds and APPROVER holds without being one.
  let orgA: CartFixtureOrganization;
  let orgB: CartFixtureOrganization;
  let MEMBER: CartFixtureActor;
  let OTHER_MEMBER: CartFixtureActor;
  let ADMIN_A: CartFixtureActor;
  let APPROVER: CartFixtureActor;
  let ADMIN_B: CartFixtureActor;
  let memberCartId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    orgA = await seedCartOrganization(h, {
      label: 'Issue 619 Org A',
      approvalRequired: true,
      members: {
        MEMBER: 'member',
        OTHER_MEMBER: 'member',
        ADMIN_A: 'administrator',
        APPROVER: { permissions: ['carts.create', 'carts.approve', 'carts.order_without_approval'] },
      },
    });
    orgB = await seedCartOrganization(h, {
      label: 'Issue 619 Org B',
      approvalRequired: true,
      members: { ADMIN_B: 'administrator' },
    });
    MEMBER = orgA.actors['MEMBER']!;
    OTHER_MEMBER = orgA.actors['OTHER_MEMBER']!;
    ADMIN_A = orgA.actors['ADMIN_A']!;
    APPROVER = orgA.actors['APPROVER']!;
    ADMIN_B = orgB.actors['ADMIN_B']!;
  }, 60_000);

  afterAll(async () => {
    orgA?.release();
    orgB?.release();
    await teardownBackendServer(h);
  });

  function call(
    actor: { cookie: string },
    method: 'GET' | 'POST',
    url: string,
    payload?: Record<string, unknown>,
  ) {
    return h.app.inject({
      method,
      url,
      cookies: { b2b_session: actor.cookie },
      headers: { ...CHANNEL, ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { payload } : {}),
    });
  }

  async function addLine(actor: { cookie: string }) {
    const res = await call(actor, 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(res.statusCode, res.body).toBe(200);
    return res;
  }

  async function stored(cartId: string): Promise<CartRow> {
    const rows = (await h
      .em()
      .getConnection()
      .execute(
        `select "status", "approval_status", "submitted_for_approval_at", "approved_at",
                "approved_by_customer_account_id", "rejected_at", "rejected_reason"
           from "carts" where "id" = ?`,
        [cartId],
      )) as CartRow[];
    expect(rows, `cart ${cartId} is stored`).toHaveLength(1);
    return rows[0]!;
  }

  /** The administrator's detail of `cartId`, parsed against the published contract (issue #657). */
  async function detailOf(actor: { cookie: string }, cartId: string): Promise<Record<string, unknown>> {
    const res = await call(actor, 'GET', `/api/v1/organization/carts/${cartId}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(disagreements(strictDetail, res.json())).toEqual([]);
    return (res.json() as { data: Record<string, unknown> }).data;
  }

  async function auditActions(cartId: string): Promise<string[]> {
    const rows = (await h
      .em()
      .getConnection()
      .execute(`select "action" from "cart_audit_entries" where "cart_id" = ? order by "occurred_at", "id"`, [
        cartId,
      ])) as Array<{ action: string }>;
    return rows.map((row) => row.action);
  }

  async function listedIds(actor: { cookie: string }, query = ''): Promise<string[]> {
    const res = await call(actor, 'GET', `/api/v1/organization/carts${query}`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Array<{ id: string }> }).data.map((cart) => cart.id);
  }

  it('a member submits: the cart is stored as pending, audited, and a second submit is refused', async () => {
    await addLine(MEMBER);
    const cartRes = await call(MEMBER, 'GET', '/api/v1/cart');
    expect(cartRes.statusCode, cartRes.body).toBe(200);
    const cart = (cartRes.json() as { data: { id: string; primaryCta: string } }).data;
    memberCartId = cart.id;
    expect(cart.primaryCta).toBe('submit_for_approval');

    const submit = await call(MEMBER, 'POST', '/api/v1/cart/submit-for-approval');
    expect(submit.statusCode, submit.body).toBe(200);
    expect((submit.json() as { data: { approvalStatus: string } }).data.approvalStatus).toBe('pending');

    const row = await stored(memberCartId);
    expect(row.approval_status).toBe('pending');
    expect(row.submitted_for_approval_at).not.toBeNull();
    expect(await auditActions(memberCartId)).toContain('approval_submitted');

    const read = (await call(MEMBER, 'GET', '/api/v1/cart')).json() as {
      data: { id: string; approvalStatus: string; primaryCta: string };
    };
    expect(read.data).toMatchObject({ id: memberCartId, approvalStatus: 'pending', primaryCta: 'awaiting_approval' });

    const again = await call(MEMBER, 'POST', '/api/v1/cart/submit-for-approval');
    expect(again.statusCode, again.body).toBe(422);
    expect((again.json() as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.CART_APPROVAL_ALREADY_SUBMITTED,
    );
  });

  it("the Organization administrator lists and reads the member's pending cart", async () => {
    expect(await listedIds(ADMIN_A, '?approvalStatus=pending')).toContain(memberCartId);

    expect(await detailOf(ADMIN_A, memberCartId)).toMatchObject({
      id: memberCartId,
      ownerCustomerAccountId: MEMBER.id,
      // Issue #751 — named as the members page names a member, the e-mail beside it.
      ownerDisplayName: 'Wp04 MEMBER',
      ownerEmail: MEMBER.email,
      orderId: null,
      approvalStatus: 'pending',
      itemCount: 1,
    });
  });

  it("a foreign Organization's administrator neither sees nor acts on the cart (404)", async () => {
    expect(await listedIds(ADMIN_B)).not.toContain(memberCartId);
    for (const [method, path, payload] of [
      ['GET', '', undefined],
      ['POST', '/approve', {}],
      ['POST', '/reject', { reason: 'Not ours' }],
    ] as const) {
      const res = await call(ADMIN_B, method, `/api/v1/organization/carts/${memberCartId}${path}`, payload);
      expect(res.statusCode, `${method} ${path}: ${res.body}`).toBe(404);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.NOT_FOUND);
    }
    expect((await stored(memberCartId)).approval_status).toBe('pending');
  });

  it('a member without carts.approve is refused (403 naming the code) and the cart is unchanged', async () => {
    for (const [method, path, payload] of [
      ['GET', '', undefined],
      ['POST', '/approve', {}],
      ['POST', '/reject', { reason: 'Not my call' }],
    ] as const) {
      const res = await call(OTHER_MEMBER, method, `/api/v1/organization/carts/${memberCartId}${path}`, payload);
      expect(res.statusCode, `${method} ${path}: ${res.body}`).toBe(403);
      const { error } = res.json() as { error: { code: string; details?: { permission?: string } } };
      expect(error.code).toBe(ERROR_CODES.ORGANIZATION_PERMISSION_REQUIRED);
      expect(error.details?.permission).toBe('carts.approve');
    }
    expect((await call(OTHER_MEMBER, 'GET', '/api/v1/organization/carts')).statusCode).toBe(403);
    expect((await stored(memberCartId)).approval_status).toBe('pending');
  });

  it('the administrator approves: the cart is stored approved, and the member may check out', async () => {
    const res = await call(ADMIN_A, 'POST', `/api/v1/organization/carts/${memberCartId}/approve`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: Record<string, unknown> }).data).toMatchObject({
      cartId: memberCartId,
      approvalStatus: 'approved',
    });

    const row = await stored(memberCartId);
    expect(row.approval_status).toBe('approved');
    expect(row.approved_at).not.toBeNull();
    expect(row.approved_by_customer_account_id).toBe(ADMIN_A.id);
    expect(await auditActions(memberCartId)).toContain('approval_approved');
    expect(await detailOf(ADMIN_A, memberCartId)).toMatchObject({
      approvalStatus: 'approved',
      approvedAt: expect.any(String),
      rejectedAt: null,
      rejectedReason: null,
    });

    const read = (await call(MEMBER, 'GET', '/api/v1/cart')).json() as {
      data: { id: string; approvalStatus: string; primaryCta: string };
    };
    expect(read.data).toMatchObject({ id: memberCartId, approvalStatus: 'approved', primaryCta: 'checkout' });

    const twice = await call(ADMIN_A, 'POST', `/api/v1/organization/carts/${memberCartId}/approve`, {});
    expect(twice.statusCode, twice.body).toBe(422);
    expect((twice.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.CART_APPROVAL_NOT_PENDING);
  });

  it('a member who changes an approved cart withdraws the approval, is told, and sends it again', async () => {
    await addLine(MEMBER);
    expect((await stored(memberCartId)).approval_status).toBe('not_required');
    expect(await auditActions(memberCartId)).toContain('approval_resubmission_required');
    expect(await listedIds(ADMIN_A, '?approvalStatus=pending')).not.toContain(memberCartId);
    const told = {
      approvalStatus: 'not_required',
      primaryCta: 'submit_for_approval',
      approvalReturn: { cause: 'cart_changed', returnedAt: expect.any(String) },
    };
    expect(((await call(MEMBER, 'GET', '/api/v1/cart')).json() as { data: unknown }).data).toMatchObject(told);
    // A further change does not hide why; the answer to an add says it too.
    const added = await addLine(MEMBER);
    expect((added.json() as { data: unknown }).data).toMatchObject(told);

    const again = await call(MEMBER, 'POST', '/api/v1/cart/submit-for-approval');
    expect(again.statusCode, again.body).toBe(200);
    expect(((await call(MEMBER, 'GET', '/api/v1/cart')).json() as { data: unknown }).data).toMatchObject({
      approvalStatus: 'pending',
      approvalReturn: null,
    });
    expect(await listedIds(ADMIN_A, '?approvalStatus=pending')).toContain(memberCartId);
  });

  it('the administrator rejects with a reason: the cart is stored rejected', async () => {
    const res = await call(ADMIN_A, 'POST', `/api/v1/organization/carts/${memberCartId}/reject`, {
      reason: 'Over the quarterly budget',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: Record<string, unknown> }).data).toMatchObject({
      cartId: memberCartId,
      status: 'rejected',
      approvalStatus: 'rejected_by_org_admin',
    });

    const row = await stored(memberCartId);
    expect(row.status).toBe('rejected');
    expect(row.approval_status).toBe('rejected_by_org_admin');
    expect(row.rejected_at).not.toBeNull();
    expect(row.rejected_reason).toBe('Over the quarterly budget');
    expect(await auditActions(memberCartId)).toContain('approval_rejected');
    expect(await detailOf(ADMIN_A, memberCartId)).toMatchObject({
      status: 'rejected',
      approvalStatus: 'rejected_by_org_admin',
      rejectedAt: expect.any(String),
      rejectedReason: 'Over the quarterly budget',
    });

    const again = await call(ADMIN_A, 'POST', `/api/v1/organization/carts/${memberCartId}/reject`, {
      reason: 'Still no',
    });
    expect(again.statusCode, again.body).toBe(422);
    expect((again.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.CART_APPROVAL_NOT_PENDING);
  });

  it("the administrator's own basket is not sent for approval: it reads checkout", async () => {
    await addLine(ADMIN_A);
    const read = (await call(ADMIN_A, 'GET', '/api/v1/cart')).json() as {
      data: { approvalStatus: string; primaryCta: string };
    };
    expect(read.data).toMatchObject({ approvalStatus: 'not_required', primaryCta: 'checkout' });
  });

  it('a holder of carts.approve who is not an administrator reaches and approves a member cart', async () => {
    await addLine(OTHER_MEMBER);
    const submit = await call(OTHER_MEMBER, 'POST', '/api/v1/cart/submit-for-approval');
    expect(submit.statusCode, submit.body).toBe(200);
    const cartId = (
      (await call(OTHER_MEMBER, 'GET', '/api/v1/cart')).json() as { data: { id: string } }
    ).data.id;
    expect(await listedIds(APPROVER, '?approvalStatus=pending')).toContain(cartId);
    expect(await detailOf(APPROVER, cartId)).toMatchObject({ id: cartId, approvalStatus: 'pending' });

    const res = await call(APPROVER, 'POST', `/api/v1/organization/carts/${cartId}/approve`, {});
    expect(res.statusCode, res.body).toBe(200);
    const row = await stored(cartId);
    expect(row.approval_status).toBe('approved');
    expect(row.approved_by_customer_account_id).toBe(APPROVER.id);
  });
});
