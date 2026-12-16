import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { seedCartOrganization, type CartFixtureOrganization } from '../../helpers/cart-approval-roles.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2502 — the platform audit entry a cart action lands names its actor
 * the way the Command Bus does (`actorFromContext`), read from the request's
 * real tenant scope:
 *
 *  - a buyer adding a line, or submitting a cart for approval, is the entry's
 *    `actor_customer_account_id`, and nothing is recorded as an impersonation;
 *  - an operator acting as that buyer is `actor_admin_user_id`, with the buyer
 *    on `impersonated_customer_account_id`.
 *
 * Each assertion reads the stored `audit_log_entries` row of this test's own cart.
 */

const CHANNEL = { 'x-sales-channel': 'pl_retail' };

interface ActorColumns {
  actor_admin_user_id: string | null;
  actor_customer_account_id: string | null;
  impersonated_customer_account_id: string | null;
}

describe('cart audit entries name their actor from the request scope (#2502)', () => {
  let h: BackendServerHandle;
  let org: CartFixtureOrganization;
  let BUYER: { id: string; cookie: string };
  let IMPERSONATED: { id: string; cookie: string };
  let SUBMITTER: { id: string; cookie: string };

  beforeAll(async () => {
    h = await setupBackendServer();
    org = await seedCartOrganization(h, {
      label: 'Issue 2502',
      approvalRequired: true,
      members: { BUYER: 'member', IMPERSONATED: 'member', SUBMITTER: 'member' },
    });
    BUYER = org.actors['BUYER']!;
    IMPERSONATED = org.actors['IMPERSONATED']!;
    SUBMITTER = org.actors['SUBMITTER']!;
  }, 60_000);

  afterAll(async () => {
    org?.release();
    await teardownBackendServer(h);
  });

  function call(cookie: string, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: { b2b_session: cookie },
      headers: { ...CHANNEL, ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { payload } : {}),
    });
  }

  async function addLine(cookie: string): Promise<string> {
    const res = await call(cookie, 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { id: string } }).data.id;
  }

  async function actorsOf(cartId: string, action: string): Promise<ActorColumns[]> {
    return withSystemScope('#2502 test: read its cart audit entries', () =>
      h
        .em()
        .getConnection()
        .execute<ActorColumns[]>(
          `select "actor_admin_user_id", "actor_customer_account_id", "impersonated_customer_account_id"
             from "audit_log_entries"
            where "object_type" = 'cart' and "object_id" = ? and "action" = ?`,
          [cartId, action],
        ),
    );
  }

  it('addItem by a buyer names the buyer as the actor, not as impersonated', async () => {
    const cartId = await addLine(BUYER.cookie);
    expect(await actorsOf(cartId, 'cart.line_added')).toEqual([
      { actor_admin_user_id: null, actor_customer_account_id: BUYER.id, impersonated_customer_account_id: null },
    ]);
  });

  it('addItem by an operator acting as a buyer names the operator and the buyer', async () => {
    const session = await h.sessionService.createSession({
      kind: 'impersonation',
      customerAccountId: IMPERSONATED.id,
      impersonatorAdminUserId: TEST_ADMIN_ID,
    });
    const cartId = await addLine(session.cookieValue);
    expect(await actorsOf(cartId, 'cart.line_added')).toEqual([
      {
        actor_admin_user_id: TEST_ADMIN_ID,
        actor_customer_account_id: null,
        impersonated_customer_account_id: IMPERSONATED.id,
      },
    ]);
  });

  it('submitForApproval by a buyer names the buyer as the actor', async () => {
    const cartId = await addLine(SUBMITTER.cookie);
    const submit = await call(SUBMITTER.cookie, 'POST', '/api/v1/cart/submit-for-approval');
    expect(submit.statusCode, submit.body).toBe(200);
    expect(await actorsOf(cartId, 'cart.approval_submitted')).toEqual([
      { actor_admin_user_id: null, actor_customer_account_id: SUBMITTER.id, impersonated_customer_account_id: null },
    ]);
  });
});
