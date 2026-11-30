import {
  CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS,
  OPPORTUNITY_HOOKABLE_ACTIONS,
  ORGANIZATION_HOOKABLE_ACTIONS,
  PRODUCT_HOOKABLE_ACTIONS,
  PROJECT_HOOKABLE_ACTIONS,
  type CustomerAccountCreateHookData,
  type OpportunityHookData,
  type OrganizationUpdateHookData,
  type ProductCreateHookData,
  type ProductUpdateHookData,
  type ProjectCreateHookData,
  type ProjectUpdateHookData,
} from '@endora-commerce/contracts';
import {
  CommandHookRefusal,
  type AfterCommitContext,
  type Command,
  type CommandBus,
  type CommandHookContext,
} from '@endora-commerce/platform/commands';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import {
  COMMAND_HOOK_FIXTURE_MARKER,
  COMMAND_HOOK_FIXTURE_VETO,
  commandHookFixtureErrorCodes,
} from './manifest.js';

/**
 * The command-hook fixture's composition (`specs/176-command-hooks-outbox/` T029).
 *
 * Two `beforeCommit` hooks, one on `organization.create` and one on
 * `organization.register` (and, since 193 T144, one on
 * `organization.admin_patch`, below), all written against the refs `organizations`
 * publishes in `@endora-commerce/contracts`, so `data` is typed by the owner's
 * declaration and nothing of `organizations` is imported.
 *
 * On a marked Organization each hook does what a real instance hook does:
 *
 *  - it runs a Command of its **own** through `ctx.run` — `command_hook_fixture.observe`,
 *    whose audit entry is the fixture's "row": written on the owner's
 *    transaction, so it commits with the Organization or not at all;
 *  - it names what it wrote with `noteAuditChanges`, which lands in the owner's
 *    one entry as `extensions.command_hook_fixture.changedFields`;
 *  - and, when the name also carries the veto word, it refuses with its own
 *    declared code — the whole Command rolls back and the caller gets
 *    `409 COMMAND_HOOK_FIXTURE_REFUSED` in their language.
 *
 * An unmarked name passes through untouched.
 *
 * Two `afterCommit` handlers (`specs/176-command-hooks-outbox/` P3, T044),
 * one per action, show the outbox end to end, and they too act only on a
 * marked Organization. The outbox row carries ids and codes only, so a handler
 * cannot read the marker; the `beforeCommit` hook, which can, remembers the
 * marked Organization's id in this composition's memory, and the handler acts
 * on a row only when its Organization is remembered. Every other row is
 * delivered as a no-op — as is every row delivered by a process other than the
 * one that took the write, which is how a split `api` / `worker` deployment
 * would run it, and is why this stays a fixture's trick. Acting, a handler
 * records what it was handed by running a Command of its own,
 * `command_hook_fixture.deliver`, whose audit entry is the evidence: the
 * context it ran in, the causation it was given, and — on the entry's own
 * columns — the request id the drain restored.
 */

interface ObservedOrganization {
  readonly organization: { readonly id: string; readonly name: string };
}

/** The fixture's own audited write: one entry, codes only (`audit-state.md` list 1). */
function observeCommand(organizationId: string, hookId: string): Command<null> {
  return {
    action: 'command_hook_fixture.observe',
    objectType: 'organization',
    objectId: organizationId,
    async run() {
      return { result: null, before: null, after: { hookId } };
    },
  };
}

function observe(hookId: string, marked: Set<string>) {
  return async (ctx: CommandHookContext<ObservedOrganization>): Promise<void> => {
    const { organization } = ctx.data;
    if (!organization.name.startsWith(COMMAND_HOOK_FIXTURE_MARKER)) return;
    await ctx.run(observeCommand(organization.id, hookId));
    ctx.noteAuditChanges(['x_command_hook_fixture_observed']);
    if (organization.name.includes(COMMAND_HOOK_FIXTURE_VETO)) {
      throw new CommandHookRefusal(
        409,
        commandHookFixtureErrorCodes.COMMAND_HOOK_FIXTURE_REFUSED,
        'The command hook fixture refused this Organization.',
      );
    }
    // After the veto: a refused Organization is never written, so there is no
    // row to deliver and nothing to remember.
    marked.add(organization.id);
  };
}

/**
 * `specs/193-admin-form-extensions/` T144 — the same "row" on the operator's
 * edit of an Organization (`organization.admin_patch`), so the PATCH's
 * `extensions` have a hook module to reach. It acts only when it is handed a
 * slice of its own (`ctx.extension`), which nothing but a request naming this
 * module sends: the fixture's own audited write, committed with the edit or not
 * at all, named in the owner's one entry, with the names of what the edit
 * changed. The slice's value is never recorded. A slice carrying `veto: true`
 * is refused with the fixture's own code, so the whole edit rolls back.
 */
function observeOrganizationPatch(hookId: string) {
  return async (ctx: CommandHookContext<OrganizationUpdateHookData>): Promise<void> => {
    if (ctx.extension === undefined) return;
    const changedFields = [...ctx.data.changedFields];
    await ctx.run({
      action: 'command_hook_fixture.observe',
      objectType: 'organization',
      objectId: ctx.data.organization.id,
      async run() {
        return { result: null, before: null, after: { hookId, extension: true, changedFields } };
      },
    });
    ctx.noteAuditChanges(['x_command_hook_fixture_observed']);
    if ((ctx.extension as { readonly veto?: unknown } | null)?.veto === true) {
      throw new CommandHookRefusal(
        409,
        commandHookFixtureErrorCodes.COMMAND_HOOK_FIXTURE_REFUSED,
        'The command hook fixture refused this Organization edit.',
      );
    }
  };
}

/**
 * `specs/193-admin-form-extensions/` WP-E4 — the same "row" on an
 * Opportunity's create and edit (`crm.opportunity.create` / `.update`), on a
 * marked title: the fixture's own audited write, committed with the
 * Opportunity or not at all, named in the owner's one entry. The slice it was
 * handed (`ctx.extension`) is never recorded, only that one came.
 */
function observeOpportunity(hookId: string) {
  return async (ctx: CommandHookContext<OpportunityHookData>): Promise<void> => {
    const { opportunity } = ctx.data;
    if (!opportunity.title.startsWith(COMMAND_HOOK_FIXTURE_MARKER)) return;
    await ctx.run({
      action: 'command_hook_fixture.observe',
      objectType: 'crm_opportunity',
      objectId: opportunity.id,
      async run() {
        return { result: null, before: null, after: { hookId, extension: ctx.extension !== undefined } };
      },
    });
    ctx.noteAuditChanges(['x_command_hook_fixture_observed']);
  };
}

/**
 * `specs/193-admin-form-extensions/` WP-E2 — the same "row" on a Project's
 * create and edit (`projects.project.create` / `.update`). A Project's hook
 * data carries ids only, so there is no title to mark: the hook acts only when
 * it is handed a slice of its own (`ctx.extension`), which nothing but a
 * request naming this module sends. The slice's value is never recorded, only
 * that one came — and, on the edit, the names of what the edit changed. A
 * slice carrying `veto: true` is refused with the fixture's own code, so the
 * whole edit rolls back.
 */
function observeProject(hookId: string) {
  return async (ctx: CommandHookContext<ProjectCreateHookData | ProjectUpdateHookData>): Promise<void> => {
    if (ctx.extension === undefined) return;
    const changedFields = 'changedFields' in ctx.data ? [...ctx.data.changedFields] : null;
    await ctx.run({
      action: 'command_hook_fixture.observe',
      objectType: 'project',
      objectId: ctx.data.projectId,
      async run() {
        return { result: null, before: null, after: { hookId, extension: true, changedFields } };
      },
    });
    ctx.noteAuditChanges(['x_command_hook_fixture_observed']);
    if ((ctx.extension as { readonly veto?: unknown } | null)?.veto === true) {
      throw new CommandHookRefusal(
        409,
        commandHookFixtureErrorCodes.COMMAND_HOOK_FIXTURE_REFUSED,
        'The command hook fixture refused this Project.',
      );
    }
  };
}

/**
 * `specs/193-admin-form-extensions/` WP-P2 (FR-127) — the same "row" on a
 * product's create and Global edit (`product.create` / `product.update`), so
 * the admin product bodies' `extensions` have a hook module to reach. It acts
 * only when it is handed a slice of its own (`ctx.extension`), which nothing
 * but a request naming this module sends: `example` is composed by many
 * catalog suites, and every other product write passes through untouched. The
 * slice's value is never recorded, only that one came — and, on the edit, the
 * names of what the edit changed. A slice carrying `veto: true` is refused
 * with the fixture's own code, so the whole write rolls back.
 */
function observeProduct(hookId: string) {
  return async (ctx: CommandHookContext<ProductCreateHookData | ProductUpdateHookData>): Promise<void> => {
    if (ctx.extension === undefined) return;
    const changedFields = 'changedFields' in ctx.data ? [...ctx.data.changedFields] : null;
    await ctx.run({
      action: 'command_hook_fixture.observe',
      objectType: 'product',
      objectId: ctx.data.product.id,
      async run() {
        return { result: null, before: null, after: { hookId, extension: true, changedFields } };
      },
    });
    ctx.noteAuditChanges(['x_command_hook_fixture_observed']);
    if ((ctx.extension as { readonly veto?: unknown } | null)?.veto === true) {
      throw new CommandHookRefusal(
        409,
        commandHookFixtureErrorCodes.COMMAND_HOOK_FIXTURE_REFUSED,
        'The command hook fixture refused this product.',
      );
    }
  };
}

/**
 * `specs/193-admin-form-extensions/` T139 — a `beforeCommit` hook on
 * `customer_account.create`, so the member create's `extensions` have a hook
 * module to reach (a key is claimed by a present module hooked on the action).
 * On an account whose first name carries the marker **and** whose write handed
 * this module its slice, it notes a field, which lands in the account's one
 * entry as `extensions.command_hook_fixture` — so the entry shows the slice
 * arrived. Any other account passes through untouched.
 */
async function observeAccount(ctx: CommandHookContext<CustomerAccountCreateHookData>): Promise<void> {
  if (!ctx.data.customerAccount.firstName.startsWith(COMMAND_HOOK_FIXTURE_MARKER.trim())) return;
  if (ctx.extension === undefined) return;
  ctx.noteAuditChanges(['x_command_hook_fixture_account_observed']);
}

/** What a delivery saw, as names, codes, booleans and ids only (`audit-state.md` list 1). */
function deliverCommand(ctx: AfterCommitContext<{ readonly organizationId: string }>, hookId: string): Command<null> {
  const tenant = getTenantContext();
  return {
    action: 'command_hook_fixture.deliver',
    objectType: 'organization',
    objectId: ctx.objectId,
    async run() {
      return {
        result: null,
        before: null,
        after: {
          hookId,
          attempt: ctx.attempt,
          tenantMode: tenant?.mode ?? null,
          pinnedToRowOrganization: tenant?.mode === 'single-org' && tenant.organizationId === ctx.organizationId,
          causationActorKind: ctx.causation.actor.kind,
          causationAdminUserId: ctx.causation.actor.actorAdminUserId,
          causationHasRequestId: (ctx.causation.requestId ?? null) !== null,
        },
      };
    },
  };
}

export function registerModule(ctx: ModuleContext): void {
  // The marked Organizations this composition's hooks saw — see the header.
  const marked = new Set<string>();
  const deliver =
    (hookId: string) =>
    async (delivery: AfterCommitContext<{ readonly organizationId: string }>): Promise<void> => {
      if (!marked.has(delivery.objectId)) return;
      await ctx.cradle<{ commandBus: CommandBus }>().commandBus.run(deliverCommand(delivery, hookId));
      marked.delete(delivery.objectId);
    };
  ctx.commandHooks([
    {
      id: 'observe-create',
      on: ORGANIZATION_HOOKABLE_ACTIONS.create,
      phase: 'beforeCommit',
      handler: observe('observe-create', marked),
    },
    {
      id: 'observe-register',
      on: ORGANIZATION_HOOKABLE_ACTIONS.register,
      phase: 'beforeCommit',
      handler: observe('observe-register', marked),
    },
    {
      id: 'observe-admin-patch',
      on: ORGANIZATION_HOOKABLE_ACTIONS.adminPatch,
      phase: 'beforeCommit',
      handler: observeOrganizationPatch('observe-admin-patch'),
    },
    {
      id: 'observe-opportunity-create',
      on: OPPORTUNITY_HOOKABLE_ACTIONS.create,
      phase: 'beforeCommit',
      handler: observeOpportunity('observe-opportunity-create'),
    },
    {
      id: 'observe-opportunity-update',
      on: OPPORTUNITY_HOOKABLE_ACTIONS.update,
      phase: 'beforeCommit',
      handler: observeOpportunity('observe-opportunity-update'),
    },
    {
      id: 'observe-project-create',
      on: PROJECT_HOOKABLE_ACTIONS.create,
      phase: 'beforeCommit',
      handler: observeProject('observe-project-create'),
    },
    {
      id: 'observe-project-update',
      on: PROJECT_HOOKABLE_ACTIONS.update,
      phase: 'beforeCommit',
      handler: observeProject('observe-project-update'),
    },
    {
      id: 'observe-product-create',
      on: PRODUCT_HOOKABLE_ACTIONS.create,
      phase: 'beforeCommit',
      handler: observeProduct('observe-product-create'),
    },
    {
      id: 'observe-product-update',
      on: PRODUCT_HOOKABLE_ACTIONS.update,
      phase: 'beforeCommit',
      handler: observeProduct('observe-product-update'),
    },
    {
      id: 'observe-account-create',
      on: CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.create,
      phase: 'beforeCommit',
      handler: observeAccount,
    },
    {
      id: 'deliver-create',
      on: ORGANIZATION_HOOKABLE_ACTIONS.create,
      phase: 'afterCommit',
      handler: deliver('deliver-create'),
    },
    {
      id: 'deliver-register',
      on: ORGANIZATION_HOOKABLE_ACTIONS.register,
      phase: 'afterCommit',
      handler: deliver('deliver-register'),
    },
  ]);
}
