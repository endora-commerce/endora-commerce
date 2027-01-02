import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { EventBus } from '@endora-commerce/platform/events';
import {
  composeModules,
  createRootContainer,
  registerValues,
} from '@endora-commerce/platform/composition';

// `inventory`'s warehouse reconcile is a *work* hook that reads its own tables.
// It is not this file's subject and it has a proof of its own
// (`test/unit/inventory/boot-reconcile-presence.test.ts`), so it is stubbed
// away rather than handed a fake EntityManager that would grow a method per
// query.
vi.mock(
  '../../../../packages/modules/inventory/src/backend/services/warehouse-channel-reconciler.js',
  () => ({
    WarehouseChannelReconciler: class {
      run = async (): Promise<void> => undefined;
    },
  }),
);

import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { generatedListForms } from '../../helpers/generated-list-forms.js';
import { generatedListCommandHooks } from '../../helpers/generated-list-command-hooks.js';
import { generatedListPolicies } from '../../helpers/generated-list-policies.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { registerModule as registerCatalog } from '../../../../packages/modules/catalog/src/backend/index.js';
import { registerModule as registerInventory } from '../../../../packages/modules/inventory/src/backend/index.js';
// `orders` is named by its **published** specifier, not by a path into its
// source, and `check:singleton-identity` is what says so: `Order` is a
// `@TransitivelyScoped` parent that `Invoice` names, the platform resolves a
// tenant chain by class *name*, and a second class of that name is an ambiguity
// `assertTransitiveParentsResolve` refuses at ORM init — which would fail every
// file in the process rather than this one.
import { registerModule as registerOrders } from '@endora-commerce/mod-orders/backend';
// `crm` by its published specifier for the same reason: `CrmOpportunity` is the
// `@TransitivelyScoped` parent of seven child classes.
import { registerModule as registerCrm } from '@endora-commerce/mod-crm/backend';
// `quote_requests` and `credit_limits` by their published specifiers as well,
// so that this file loads the entity classes the rest of the process loads
// rather than a second copy of each from source.
import { registerModule as registerQuoteRequests } from '@endora-commerce/mod-quote-requests/backend';
import { registerModule as registerCreditLimits } from '@endora-commerce/mod-credit-limits/backend';
// `organizations` and `customers` by their published specifiers too: both
// contribute a record type to `admin_search`'s registry
// (`specs/150-admin-global-search/`), and both own entities the rest of the
// process loads from `dist`.
import { registerModule as registerOrganizations } from '@endora-commerce/mod-organizations/backend';
import { registerModule as registerCustomers } from '@endora-commerce/mod-customers/backend';
import { registerModule as registerComparisons } from '@endora-commerce/mod-comparisons/backend';
// `projects` pushes its `project` Task context into `tasks`' registry
// (`specs/163-projects-and-tasks/`, User Story 2), by its published specifier
// like the rest.
import { registerModule as registerProjects } from '@endora-commerce/mod-projects/backend';
// `tasks` offers the Task record type to `admin_search`'s registry
// (`specs/163-projects-and-tasks/`, User Story 11).
import { registerModule as registerTasks } from '@endora-commerce/mod-tasks/backend';
// `forms` offers `forms.entry.submitted.v1` to `webhooks`' registry
// (`specs/170-forms-module/`), by its published specifier like the rest.
import { registerModule as registerForms } from '@endora-commerce/mod-forms/backend';
// `cms` and `blog` contribute their address sources to `url_redirects`' registry
// (`specs/213-url-redirects/` T042, T043), by their published specifiers like the rest.
import { registerModule as registerCms } from '@endora-commerce/mod-cms/backend';
import { registerModule as registerBlog } from '@endora-commerce/mod-blog/backend';
// `filter_landing_pages` contributes its address source to the same registry (T071), and the `landing`
// type to `seo`'s sitemap registry (T061, both `specs/218-filter-landing-pages/`).
import { registerModule as registerFilterLandingPages } from '@endora-commerce/mod-filter-landing-pages/backend';
// `payment_methods` and `delivery_methods` contribute the methods that name an order status to
// `orders`' reference registry (issue #3976), by their published specifiers like the rest.
import { registerModule as registerPaymentMethods } from '@endora-commerce/mod-payment-methods/backend';
import { registerModule as registerDeliveryMethods } from '@endora-commerce/mod-delivery-methods/backend';

/**
 * **A contribution to a registry that was never registered is dropped**
 * (owner ruling, 2026-09-12; feature 117, A4).
 *
 * ## What this file is the standing instrument for
 *
 * `backend/acceptance/instance-expected-state.json`'s A4 measured a scaffolded
 * instance migrating 118 migrations and then dying on boot with
 * `ModuleCompositionError: [kernel] module 'catalog' failed in its boot hook:
 * Could not resolve 'promptActionToolRegistry'`.
 *
 * The finding is about the **declaration** rather than about that hook. A
 * module's `dependencies` guarantee the owner is installed — `endora new
 * instance` writes the modules declaring `activation.nonDeactivatable` closed
 * over that array and over **nothing else** — and `contributes-to`
 * deliberately withdraws the guarantee, which is its whole purpose, since
 * declaring `prompt_actions` as a dependency would make an optional assistant
 * undeactivatable for as long as `catalog` and `orders` are present.
 *
 * The deactivation-consequence ledger's four answers are all about an owner an
 * **operator switched off**. There is no answer for an owner an **instance
 * never installed**, and in this repository — where every module is always
 * composed — the difference could not arise until an instance executed it.
 *
 * ## What is asserted, and what is deliberately not
 *
 * The repair is a **platform mechanism**, not a guard in a module, so this file
 * asserts the property against the modules' **unmodified** sources: not one of
 * the three contributors has a line about composition membership in it, and a
 * fourth contributor gets the same answer without writing one. That is the
 * ruling — a module contributes to another module's registry without knowing
 * whether that registry exists in this composition.
 *
 * ## The population is derived, and the coverage is two-way
 *
 * The edges come off the registered manifests on every run, so a fourth
 * `contributes-to` edge is judged by existing (D-100). The coverage table is
 * reconciled both ways: an edge with no composition here fails, and a
 * composition for a contributor no manifest declares fails in the same sweep.
 *
 * ## Both directions of each edge, deliberately
 *
 * A mechanism that dropped the contribution unconditionally would satisfy the
 * absent case and silently empty the assistant's tool catalogue everywhere
 * else. So each contributor is composed twice: once with the owner's names
 * withheld, where the boot must survive and nothing may be pushed, and once
 * with them present, where the contribution must actually arrive.
 *
 * Deliberately a unit test: no database, no Redis, no Meilisearch.
 */

/** One `contributes-to` edge, as the manifests declare it. */
interface ContributionEdge {
  readonly contributor: string;
  readonly owner: string;
  readonly name: string;
}

const DECLARED_EDGES: readonly ContributionEdge[] = REGISTERED_MANIFESTS.flatMap((entry) =>
  (entry.manifest.nonBindingDependencies ?? [])
    .filter((edge) => edge.kind === 'contributes-to')
    .map((edge) => ({
      contributor: entry.manifest.id,
      owner: edge.moduleId,
      name: edge.name,
    })),
);

/**
 * Presence is loaded for every registered module, so a hook that probes it —
 * `inventory`'s warehouse reconcile is one — reaches its own work rather than
 * `ModulePresenceNotLoadedError`. This file's subject is the *availability*
 * axis, so the *activation* axis is pinned wide open: every finding below is
 * then about a name that is not in the composition, never about a module the
 * fixture happened to switch off.
 */
registryCache.__setEnabledForTesting(REGISTERED_MANIFESTS.map((entry) => entry.manifest.id));

const keyOf = (edge: ContributionEdge): string =>
  `${edge.contributor} -> ${edge.owner}:${edge.name}`;

/**
 * What one composition observed.
 *
 * `contributed` is the count the *sink* saw, so "the push was dropped" and "the
 * push happened" are distinguishable: only the first is a correct answer to an
 * absent owner, and only the second to a present one.
 */
interface Composition {
  readonly runBootHooks: () => Promise<void>;
  readonly contributed: () => number;
}

function compose(
  moduleId: string,
  registerModule: (ctx: never) => void,
  ownerNames: readonly string[],
  withOwner: boolean,
  extraValues: Record<string, unknown> = {},
): Composition {
  const container = createRootContainer();
  let contributed = 0;
  const sink = {
    register: (): void => {
      contributed += 1;
    },
  };
  registerValues(container, {
    emFactory: (): EntityManager => ({}) as EntityManager,
    eventBus: new EventBus(),
    auditLogService: {},
    redis: {},
    ...extraValues,
    // Withholding the name is what an instance that never installed the owner
    // looks like. Registering it as `undefined` would be a different
    // composition altogether — the name would be *registered*, and the
    // mechanism correctly leaves a registered name alone.
    ...(withOwner ? Object.fromEntries(ownerNames.map((name) => [name, sink])) : {}),
  });
  // `specs/193-admin-form-extensions/` WP-E1, WP-P1 — `organizations` and `catalog` register their field sets' writers,
  // which a root with no form registry refuses; sealed against the composed module's declarations.
  const forms = generatedListForms([moduleId]);
  // `specs/188-policy-points/` — `organizations` binds its two policy points: `organizations.moderation` (WP-B) and
  // `organizations.registrationConflict` (`specs/191-membership-join-requests/`).
  const policies = generatedListPolicies([moduleId]);
  // `specs/191-membership-join-requests/` WP-4 — `organizations` registers the
  // join requests' notices as `afterCommit` hooks on its own actions.
  const hooks = generatedListCommandHooks();
  const composed = composeModules(
    [{ id: moduleId, version: '1.0.0', registerModule: registerModule as never }],
    {
      container,
      eventBus: new EventBus(),
      log: { info: () => {}, warn: () => {}, error: () => {} },
      formRegistry: forms.registry,
      forms: forms.data,
      policyRegistry: policies.registry,
      policies: policies.data,
      commandHookRegistry: hooks.registry,
      commandHooks: hooks.data,
    },
  );
  return { runBootHooks: () => composed.runBootHooks(), contributed: () => contributed };
}

/** Reports `moduleId` off until `afterEach` restores every registered module. */
function withoutOwnWork(moduleId: string): void {
  registryCache.__setEnabledForTesting(
    REGISTERED_MANIFESTS.map((entry) => entry.manifest.id).filter((id) => id !== moduleId),
  );
}

/**
 * One composer per contributor.
 *
 * The names are grouped by **contributor** rather than per edge, because a
 * module's boot hooks all run in one `runBootHooks()`: withholding one of
 * `catalog`'s two `prompt_actions` sinks while supplying the other would
 * compose a state no instance is ever in.
 *
 * Every `extraValues` name below is owned by a module the contributor declares
 * in `dependencies`, so an instance always has it — they are supplied here to
 * keep the edge under test the only variable.
 */
const COMPOSERS: Readonly<
  Record<string, (withOwner: boolean, ownerNames: readonly string[]) => Composition>
> = {
  catalog: (withOwner, ownerNames) =>
    compose('catalog', registerCatalog, ownerNames, withOwner, {
      assetReferenceRegistry: { register: () => {} },
      salesChannelMembershipPort: {},
      salesChannelMembershipAdmissionChecks: { register: () => {} },
      salesChannelBridgeRegistry: { register: () => {} },
      auditReferenceRegistry: { register: () => {} },
    }),
  orders: (withOwner, ownerNames) =>
    compose('orders', registerOrders, ownerNames, withOwner, {
      emailDefaultsPort: { register: () => {} },
      salesChannelAttributionRegistry: { register: () => {} },
      // Issue #428 — the minimum-order-value write validator, pushed into
      // `settings`' registry, a module `orders` declares in `dependencies`.
      settingWriteValidatorRegistry: { register: () => {} },
      // Issue #3898 — the stock settlement notice beside `orders.stock.consume_on_sent`, pushed
      // into the same module's notice registry.
      settingNoticeRegistry: { register: () => {} },
    }),
  // `crm` offers three of its events to `webhooks`' registry
  // (`specs/143-crm-sales-opportunities/`, User Story 16). Its five other boot
  // hooks push into registries of modules it declares in `dependencies` — the
  // fourth is the Event reminder e-mail's defaults (User Story 21), the fifth the
  // quote-led mode's notice in `settings`' registry (`specs/209-quote-led-crm/` FR-002).
  crm: (withOwner, ownerNames) =>
    compose('crm', registerCrm, ownerNames, withOwner, {
      assetReferenceRegistry: { register: () => {} },
      salesChannelAttributionRegistry: { register: () => {} },
      auditReferenceRegistry: { register: () => {} },
      emailDefaultsPort: { register: () => {} },
      settingNoticeRegistry: { register: () => {} },
    }),
  // `credit_limits` offers `credit_limit.adjusted.v1` to `webhooks`' registry.
  // It has no other boot hook.
  credit_limits: (withOwner, ownerNames) => compose('credit_limits', registerCreditLimits, ownerNames, withOwner),
  // `quote_requests` offers `rfq.created.v1` and `rfq.expired.v1` to the same
  // registry, and pushes the Quote request document type into
  // `document_templates`' registry (`specs/153-quote-request-pdf-template/`).
  // Its other boot hooks push into `sales_channels`' attribution registry and
  // the Quote request PDF e-mail's defaults into `transactional_emails`', and
  // (`specs/208-quote-line-editing/`) the line settings' write rule into
  // `settings`' validator registry — owners it declares in `dependencies`.
  quote_requests: (withOwner, ownerNames) =>
    compose('quote_requests', registerQuoteRequests, ownerNames, withOwner, {
      salesChannelAttributionRegistry: { register: () => {} },
      emailDefaultsPort: { register: () => {} },
      settingWriteValidatorRegistry: { register: () => {} },
    }),
  // `organizations` offers the Organization record type to `admin_search`'s
  // registry. Its four other boot hooks push into registries of modules it
  // declares in `dependencies` (or is the tenancy root for) — since
  // `specs/191-membership-join-requests/` (A1), `settings`' validator registry
  // (`organizations.join_requests.time_zone`).
  organizations: (withOwner, ownerNames) =>
    compose('organizations', registerOrganizations, ownerNames, withOwner, {
      salesChannelBridgeRegistry: { register: () => {} },
      emailDefaultsPort: { register: () => {} },
      countryReferenceRegistry: { register: () => {} },
      settingWriteValidatorRegistry: { register: () => {} },
      // Feature 170 — the role cache's cross-process drop listens on the
      // composition's subscriber connection, which every instance has.
      redisSubscriber: { subscribe: async () => 1, on: () => undefined },
    }),
  // `customers` offers the Customer record type to the same registry. Its other
  // boot hook — issue #1295 — pushes the admin password-reset e-mail's defaults
  // into `transactional_emails`', a module it declares in `dependencies`.
  customers: (withOwner, ownerNames) =>
    compose('customers', registerCustomers, ownerNames, withOwner, {
      emailDefaultsPort: { register: () => {} },
    }),
  // `comparisons` pushes the Product comparison document type into
  // `document_templates`' registry (`specs/152-compare-pdf-template/`), from its
  // only boot hook.
  // It also adds its step to `organizations`' sign-in registry (issue #3096), a declared dependency.
  comparisons: (withOwner, ownerNames) =>
    compose('comparisons', registerComparisons, ownerNames, withOwner, {
      customerSignInStepRegistry: { register: () => {} },
    }),
  // `projects` contributes to `tasks`' context registry and — User Story 11 —
  // `admin_search`'s; it pushes into `settings`' validator registry, — User
  // Story 7 — the asset-reference and audit-reference registries, and — User
  // Story 8 — the Stage deadline alert e-mail's defaults into
  // `transactional_emails`', owners it declares in `dependencies`.
  projects: (withOwner, ownerNames) =>
    compose('projects', registerProjects, ownerNames, withOwner, {
      settingWriteValidatorRegistry: { register: () => {} },
      assetReferenceRegistry: { register: () => {} },
      auditReferenceRegistry: { register: () => {} },
      emailDefaultsPort: { register: () => {} },
    }),
  // `tasks` offers the Task record type to `admin_search`'s registry. Its other
  // boot hooks push into `audit_logs`' reference registry and — since
  // `specs/165-task-management/` User Story 1 — `assets_library`'s
  // asset-reference registry, and — User Story 7 — `settings`' validator
  // registry (`tasks.time_zone`) and `transactional_emails`' e-mail defaults,
  // modules it declares in `dependencies`.
  tasks: (withOwner, ownerNames) =>
    compose('tasks', registerTasks, ownerNames, withOwner, {
      auditReferenceRegistry: { register: () => {} },
      assetReferenceRegistry: { register: () => {} },
      settingWriteValidatorRegistry: { register: () => {} },
      emailDefaultsPort: { register: () => {} },
    }),
  // `forms` offers `forms.entry.submitted.v1` to `webhooks`' registry
  // (`specs/170-forms-module/` contracts/events-and-webhook.md §1). It has no
  // other boot hook.
  forms: (withOwner, ownerNames) => compose('forms', registerForms, ownerNames, withOwner),
  // `cms` and `blog` offer their address sources to `url_redirects`' registry
  // (`specs/213-url-redirects/` T042, T043). Their other boot hooks are *work* —
  // a seeded-hook reconcile, a default category and two roles — each gated on the
  // module's own presence and reading its own tables, which is not this file's
  // subject. So each is composed with its own module reported off for the boot:
  // the work hooks return first, and the contribution-only hooks, which ask
  // nothing about presence, are what is left to prove.
  cms: (withOwner, ownerNames) => {
    withoutOwnWork('cms');
    return compose('cms', registerCms, ownerNames, withOwner, {
      resolvedModuleRegistry: [],
      commandBus: {},
      salesChannelBridgeRegistry: { register: () => {} },
      settingWriteValidatorRegistry: { register: () => {} },
      assetReferenceRegistry: { register: () => {} },
      languageReferenceRegistry: { register: () => {} },
    });
  },
  blog: (withOwner, ownerNames) => {
    withoutOwnWork('blog');
    return compose('blog', registerBlog, ownerNames, withOwner, {
      assetReferenceRegistry: { register: () => {} },
      salesChannelBridgeRegistry: { register: () => {} },
      settingWriteValidatorRegistry: { register: () => {} },
      cmsReservedSegmentRegistry: { register: () => {} },
      languageReferenceRegistry: { register: () => {} },
    });
  },
  // `filter_landing_pages` offers its `filter_landing_page` address source to `url_redirects`'
  // registry (`specs/218-filter-landing-pages/` T071), and the `landing` type to `seo`'s sitemap
  // registry (T061). Its other boot hooks push its document
  // references into `assets_library`'s registry, a module it declares in `dependencies`, and arm
  // the landing index's cross-process listener — work gated on its own presence, so it is
  // composed with itself reported off, as `cms` and `blog` are.
  filter_landing_pages: (withOwner, ownerNames) => {
    withoutOwnWork('filter_landing_pages');
    return compose('filter_landing_pages', registerFilterLandingPages, ownerNames, withOwner, {
      assetReferenceRegistry: { register: () => {} },
    });
  },
  // `payment_methods` and `delivery_methods` offer their methods' order-status references to
  // `orders`' registry (issue #3976). Their other boot hook pushes their channel bridges into
  // the platform's `salesChannelBridgeRegistry`, which every composition registers.
  payment_methods: (withOwner, ownerNames) =>
    compose('payment_methods', registerPaymentMethods, ownerNames, withOwner, {
      salesChannelBridgeRegistry: { register: () => {} },
    }),
  delivery_methods: (withOwner, ownerNames) =>
    compose('delivery_methods', registerDeliveryMethods, ownerNames, withOwner, {
      salesChannelBridgeRegistry: { register: () => {} },
    }),
  inventory: (withOwner, ownerNames) =>
    compose('inventory', registerInventory, ownerNames, withOwner, {
      // Issue #3920 — the write rule of `defined_order`, pushed into `settings`' registry, a module
      // `inventory` declares in `dependencies`.
      settingWriteValidatorRegistry: { register: () => {} },
      countryReferenceRegistry: { register: () => {} },
      auditReferenceRegistry: { register: () => {} },
      emailDefaultsPort: { register: () => {} },
    }),
};

const BY_CONTRIBUTOR = new Map<string, ContributionEdge[]>();
for (const edge of DECLARED_EDGES) {
  const existing = BY_CONTRIBUTOR.get(edge.contributor);
  if (existing === undefined) BY_CONTRIBUTOR.set(edge.contributor, [edge]);
  else existing.push(edge);
}

afterEach(() => {
  registryCache.__setEnabledForTesting(REGISTERED_MANIFESTS.map((entry) => entry.manifest.id));
});

describe('a contributes-to push survives an absent owner (feature 117, A4)', () => {
  it('reads a non-empty population off the registered manifests', () => {
    // The refusal a vacuous pass would need: with no edge derived, every
    // assertion below is over an empty table and this file reports a cheerful
    // green about nothing (issue #113).
    expect(
      DECLARED_EDGES.length,
      'no manifest declares a `contributes-to` edge — this file is judging nothing',
    ).toBeGreaterThan(0);
  });

  it('covers every declared edge, and covers no edge nobody declares', () => {
    expect(
      Object.keys(COMPOSERS).sort(),
      'a contributes-to edge with no composition here is an edge nothing proves survives an ' +
        'absent owner; a composition for a contributor no manifest declares is stale',
    ).toEqual([...BY_CONTRIBUTOR.keys()].sort());
  });

  for (const [contributor, edges] of BY_CONTRIBUTOR) {
    const ownerNames = edges.map((edge) => edge.name);
    const description = edges.map(keyOf).join(', ');

    it(`boots with the owner absent: ${description}`, async () => {
      const composer = COMPOSERS[contributor];
      expect(composer, `no composition for '${contributor}'`).toBeDefined();
      const composition = composer!(false, ownerNames);

      // The defect, stated as the assertion: this threw
      // `Could not resolve '<name>'`, `runBootHooks` re-threw it as
      // `ModuleCompositionError`, and `index.ts` turned that into exit 1
      // before the health route existed.
      await expect(composition.runBootHooks()).resolves.toBeUndefined();
      expect(
        composition.contributed(),
        'a contribution with no registry to receive it is dropped, not delivered somewhere else',
      ).toBe(0);
    });

    it(`still contributes when the owner is composed: ${description}`, async () => {
      const composition = COMPOSERS[contributor]!(true, ownerNames);
      await composition.runBootHooks();

      // The other direction, and the reason it is here: a mechanism that
      // dropped unconditionally passes the test above and silently empties the
      // tool catalogue in every complete composition.
      expect(
        composition.contributed(),
        'the contribution must still arrive when its owner is part of the composition',
      ).toBeGreaterThan(0);
    });
  }
});

/**
 * `crm` declares `settings` in `dependencies`, so a complete instance always has
 * `settingNoticeRegistry`; a composition that boots `crm` alone (the
 * asset-reference proof in `test/integration/crm/attachments.test.ts` is one)
 * does not. The quote-led notice (`specs/209-quote-led-crm/` FR-002) is then
 * skipped rather than failing the boot hook, and still pushed when the
 * registry is there.
 */
describe('crm boots without the settings notice registry (specs/209-quote-led-crm/)', () => {
  const crmValues = (notices: Record<string, unknown>): Record<string, unknown> => ({
    assetReferenceRegistry: { register: () => {} },
    salesChannelAttributionRegistry: { register: () => {} },
    auditReferenceRegistry: { register: () => {} },
    emailDefaultsPort: { register: () => {} },
    ...notices,
  });

  it('boots with no settingNoticeRegistry registered', async () => {
    const composition = compose('crm', registerCrm, ['webhookEventRegistry'], true, crmValues({}));
    await expect(composition.runBootHooks()).resolves.toBeUndefined();
  });

  it('registers the quote-led notice when the registry is there', async () => {
    const registered: unknown[] = [];
    const composition = compose(
      'crm',
      registerCrm,
      ['webhookEventRegistry'],
      true,
      crmValues({ settingNoticeRegistry: { register: (notice: unknown) => registered.push(notice) } }),
    );
    await composition.runBootHooks();
    expect(registered).toHaveLength(1);
  });
});
