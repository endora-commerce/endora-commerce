import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandHookPlanResponseSchema } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';

/**
 * `specs/176-command-hooks-outbox/` T037 (FR-026, FR-040) — the read-only
 * execution plan: every action a composed module declares hookable, and every
 * registered hook at its position, with its module's live presence.
 *
 * Composed as the `example` deployment, whose `command_hook_fixture` hooks
 * `organization.create`, `organization.register` and (since
 * `specs/193-admin-form-extensions/` T139) `customer_account.create`, (since
 * WP-E2) `projects.project.create` and `.update`, (since WP-E4)
 * `crm.opportunity.create` and `.update`, (since T144)
 * `organization.admin_patch`, and (since WP-P2) `product.create` and
 * `.update`, so the plan has a population rather
 * than being green over an empty list.
 */

const PLAN = '/api/v1/admin/command-hooks';
const FIXTURE = 'command_hook_fixture';

/**
 * The fixture's hooks as the plan lists them, in execution order. One exact
 * list, so a later hook is a new line here rather than a changed number, and an
 * unexpected row still reds both cases.
 */
const FIXTURE_HOOKS = [
  // 193 WP-E4 — its two hooks on crm's Opportunity writes.
  { action: 'crm.opportunity.create', phase: 'beforeCommit', position: 1, id: 'observe-opportunity-create' },
  { action: 'crm.opportunity.update', phase: 'beforeCommit', position: 1, id: 'observe-opportunity-update' },
  // 193 T139 — the member create's `extensions` reach this hook.
  { action: 'customer_account.create', phase: 'beforeCommit', position: 1, id: 'observe-account-create' },
  // 193 T144 — the Organization admin edit, acting only on a slice of the fixture's own.
  { action: 'organization.admin_patch', phase: 'beforeCommit', position: 1, id: 'observe-admin-patch' },
  { action: 'organization.create', phase: 'beforeCommit', position: 1, id: 'observe-create' },
  // 176 P3 — the fixture's afterCommit handlers, after each action's beforeCommit hooks.
  // 176 P4 — with no position: the outbox promises no order across rows.
  { action: 'organization.create', phase: 'afterCommit', position: null, id: 'deliver-create' },
  { action: 'organization.register', phase: 'beforeCommit', position: 1, id: 'observe-register' },
  { action: 'organization.register', phase: 'afterCommit', position: null, id: 'deliver-register' },
  // 193 WP-P2 — the product create and Global edit, acting only on a slice of the fixture's own.
  { action: 'product.create', phase: 'beforeCommit', position: 1, id: 'observe-product-create' },
  { action: 'product.update', phase: 'beforeCommit', position: 1, id: 'observe-product-update' },
  // 193 WP-E2 — the Project create and edit, acting only on a slice of the fixture's own.
  { action: 'projects.project.create', phase: 'beforeCommit', position: 1, id: 'observe-project-create' },
  { action: 'projects.project.update', phase: 'beforeCommit', position: 1, id: 'observe-project-update' },
] as const;

const fixtureRows = (moduleEnabled: boolean) => FIXTURE_HOOKS.map((hook) => ({ ...hook, module: FIXTURE, moduleEnabled }));

describe('GET /api/v1/admin/command-hooks (176 T037)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer({ deployment: 'example' });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it("lists organizations' declarations and the fixture's hooks, in execution order", async () => {
    const res = await h.app.inject({ method: 'GET', url: PLAN, cookies: { b2b_session: 'stub-admin-session' } });
    expect(res.statusCode).toBe(200);
    const body = CommandHookPlanResponseSchema.parse(res.json());
    expect(body.actions.filter((action) => action.owner === 'organizations').map((action) => action.action)).toEqual([
      'organization.admin_patch',
      'organization.convert_to_company',
      'organization.create',
      // `specs/191-membership-join-requests/` — the join-request Commands are hookable.
      'organization.join_request.approve',
      'organization.join_request.create',
      'organization.join_request.expire',
      'organization.join_request.reject',
      'organization.join_request.submit',
      'organization.join_request.withdraw',
      // `specs/192-organization-merge/` T035 — the merge start is hookable (FR-061).
      'organization.merge.start',
      'organization.register',
      'organization.set_custom_field_values',
      'organization.tax_id.change',
    ]);
    expect(body.items.filter((item) => item.module === FIXTURE)).toEqual(fixtureRows(true));
  });

  it('reports a switched-off hook module live, without dropping it from the plan', async () => {
    const before = registryCache.enabledIds();
    registryCache.__setEnabledForTesting(before.filter((id) => id !== FIXTURE));
    try {
      const res = await h.app.inject({ method: 'GET', url: PLAN, cookies: { b2b_session: 'stub-admin-session' } });
      const body = CommandHookPlanResponseSchema.parse(res.json());
      expect(body.items.filter((item) => item.module === FIXTURE)).toEqual(fixtureRows(false));
    } finally {
      registryCache.__setEnabledForTesting([...before]);
    }
  });

  it('requires an admin session', async () => {
    const res = await h.app.inject({ method: 'GET', url: PLAN });
    expect(res.statusCode).toBe(401);
  });
});
