/**
 * The fixture deployment: one overlay tree that exercises **every** seam a
 * deployment can use (SC-008).
 *
 * This repository holds two overlay modules, one decoration, one interceptor and
 * one registration between them, and asserts almost nothing about the rest. A
 * check whose acceptance instrument is that tree is a check proving that three
 * of its nine kinds work. So the acceptance instrument is here.
 *
 * **It is source text, and it enters at the top of the analysis** (issue #130).
 * `deriveDivergence` takes the deployment's sources, the route table, the owner
 * map, the declaration and `ModuleContext`'s members, and every classification —
 * the receiver, the seam spelling, the literal resolution, the owner attribution,
 * the rung — runs over what is handed in. A fixture that entered lower, with the
 * sites already resolved, would prove the reporter and leave the whole walk
 * unproven, which is the family issue #130 is about.
 *
 * A tree on disk was the alternative and was rejected for two measured reasons:
 * `.ts` files under `backend/test/` are type-checked and linted, so a fixture
 * exercising a *refused* shape (a computed decoration name) would have to be
 * written to compile; and a third real deployment under `backend/src/apps/`
 * acquires committed artefacts, a permission inventory run and an off-state
 * proof, none of which this feature asked for.
 */
import {
  deriveDivergence,
  moduleContextSeams,
  routeIdentities,
  type DivergenceInput,
  type DivergenceResult,
  type OverlaySource,
} from '../../scripts/lib/divergence.js';

/**
 * `ModuleContext`'s interface, as a fixture.
 *
 * The seam population is read from the platform's source in a real run; here it
 * is written out, because a fixture that imported the real file would make every
 * case below depend on a file this feature is otherwise not about — and because
 * the `unclassified-seam` proof needs a member the rung table does not name,
 * which cannot be added to the platform.
 */
export const MODULE_CONTEXT_SOURCE = `
export interface ModuleContext {
  readonly module: { readonly id: string; readonly version: string };
  readonly di: {
    register(registrations: Record<string, Registration>): void;
    providePort<T>(name: string, registration: Registration<T>): void;
    decorate<T>(name: string, wrap: (inner: T) => T): void;
  };
  asClass<T>(ctor: Constructor<T>): RegistrationBuilder<T>;
  asFunction<T, C>(fn: (cradle: C) => T): RegistrationBuilder<T>;
  asValue<T>(value: T): Registration<T>;
  cradle<C extends object>(): C;
  routes(register: (app: FastifyInstance) => void): void;
  ungatedRoutes(reason: string, register: (app: FastifyInstance) => void): void;
  rootPlugin(reason: string, plugin: ModulePlugin): void;
  worker<W extends Worker>(worker: W): W;
  subscribe(event: string, handler: (payload: unknown) => void): void;
  interceptors(entries: readonly InterceptorRegistration[]): void;
  commandHooks(entries: readonly CommandHookEntry[]): void;
  commandMiddleware(entries: readonly CommandMiddlewareEntry[]): void;
  onBoot(hook: ModuleBootHook): void;
  readonly log: PlatformLogger;
}
`;

/**
 * The fixture deployment's overlay module — every recorded seam, once.
 *
 * Twelve kinds; eight of them appear here as seam calls (`omission` comes from
 * the declaration, `port-consumed` from the `lazyPort` call below, which is in
 * this same file, `column-extension` from the exported
 * `defineColumnExtension(…)` declaration — `specs/190-overlay-full-modules/`
 * FR-047 — and `command-middleware` from the manifest declaration in
 * {@link FIXTURE_MANIFEST}, `specs/189-command-middleware/` FR-034; the
 * `ctx.commandMiddleware` call below registers its code and adds no entry). The three `own-surface` seams are here too, deliberately: they must
 * produce **no** entry, and a fixture without them cannot prove that.
 */
export const FIXTURE_OVERLAY = `
import type { ModuleContext } from '../../../../kernel/index.js';
import { lazyPort } from '../../../../kernel/lazy-port.js';
import { ORGANIZATION_HOOKABLE_ACTIONS } from '@endora-commerce/contracts';
import { Worker } from 'bullmq';
import { defineColumnExtension } from '@endora-commerce/platform/kernel';

const REBATE_EVENT = 'orders.placed';

export const schemaExtensions = [
  defineColumnExtension({
    host: 'organizations',
    module: 'acme_overlay',
    columns: { erpCode: { type: 'varchar', length: 32, nullable: true } },
  }),
];

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({
    acmeRebateService: ctx.asClass(AcmeRebateService).singleton(),
  });

  ctx.di.providePort('acmeRebatePort', ctx.asClass(AcmeRebateService).singleton());

  ctx.di.decorate<Pricing>('pricingService', (inner) => wrap(inner));

  ctx.subscribe(REBATE_EVENT, async (payload) => {
    await handle(payload);
  });

  ctx.interceptors([
    {
      id: 'require-po-number',
      target: 'POST /api/v1/orders',
      phase: 'pre',
      order: 10,
      handler: async (input) => input,
    },
  ]);

  ctx.commandHooks([
    {
      id: 'stamp-erp-code',
      on: ORGANIZATION_HOOKABLE_ACTIONS.create,
      phase: 'beforeCommit',
      handler: async (hook) => stamp(hook),
    },
  ]);

  ctx.commandMiddleware([{ id: 'legal-hold', phase: 'admit', admit: (meta) => refuseHeld(meta) }]);

  ctx.rootPlugin('Acme stamps every response with its contract id.', acmePlugin);

  ctx.worker(new Worker('acme-rebate-sweep', async (job) => handleJob(job)));

  // The three seams that are a module's own surface: they must produce no entry.
  ctx.routes(async (app) => {
    app.get('/api/v1/admin/acme/ping', async () => ({ pong: true }));
  });
  ctx.ungatedRoutes('A liveness probe cannot be gated on the module it reports on.', async (app) => {
    app.get('/api/v1/acme/healthz', async () => ({ ok: true }));
  });
  ctx.onBoot(async () => {
    await seed();
  });

  const orders = lazyPort<OrderReadPort>(ctx, 'orderReadPort');
  void orders;
}
`;

/** The fixture overlay module's manifest — where its command middleware is declared (189). */
export const FIXTURE_MANIFEST = `
import { defineModuleManifest } from '@endora-commerce/contracts';

export const manifest = defineModuleManifest({
  id: 'acme_overlay',
  name: 'Acme overlay',
  version: '1.0.0',
  dependencies: ['organizations'],
  commandMiddleware: [{ id: 'legal-hold', phase: 'admit', actions: ['organization.'] }],
  formOverrides: [{ target: 'organization.taxId', labelKey: 'fields.nip', reason: 'Polish buyers know it as NIP.' }],
  policyContributions: [
    {
      point: 'organizations.moderation',
      id: 'vat-registered',
      reasonCodes: ['vat_registered'],
      reason: 'Holds a new business that is not VAT-registered, so a person checks it.',
    },
  ],
});
`;

/** Every route registration the fixture composition serves. */
export const FIXTURE_ROUTES = `
export function registerModule(ctx: ModuleContext): void {
  ctx.routes(async (app) => {
    app.post('/api/v1/orders', async () => ({}));
  });
}
`;

/**
 * The fourteen keys the fixture's own tree derives, with a sentence each. Its
 * two grant entries, the `form-override-grant` and the `policy-participant-grant`,
 * carry their reasons where the grants are written, as an omission does
 * (193 FR-051, 188 FR-016).
 */
export const FIXTURE_REASONS: Readonly<Record<string, string>> = {
  'registration:acme_overlay:acmeRebateService':
    'Core registers no rebate service; this one is Acme’s own and exists to hold the ' +
    'per-contract rebate table the wrap below reads.',
  'port-provided:acme_overlay:acmeRebatePort':
    'Published so that Acme’s second overlay module can read the rebate table without ' +
    'importing this module’s internals, which is the rule a core module is held to as well.',
  'decoration:acme_overlay:pricingService':
    'Core resolves a line price from the price lists a customer is entitled to; Acme applies ' +
    'a per-contract rebate after list price, delegating to core so its fixes still arrive.',
  'subscription:acme_overlay:orders.placed':
    'Core places the order and emits; Acme mirrors the line totals into its own ledger. It ' +
    'observes and changes nothing core did.',
  'interceptor:acme_overlay:POST /api/v1/orders#pre':
    'Core accepts an order with no purchase-order number; Acme’s finance system cannot, so ' +
    'the interceptor refuses such a submission before the handler runs.',
  'command-hook:acme_overlay:organization.create#stamp-erp-code':
    'Core creates an Organization with no ERP code; Acme writes its own code into its own table ' +
    'inside the same transaction, so an Organization never exists without one.',
  'command-middleware:acme_overlay:legal-hold':
    'Core admits every Command; Acme refuses an Organization write while that Organization is ' +
    'under a legal hold, children of a bigger write included, before anything is written.',
  'root-plugin:acme_overlay:Acme stamps every response with its contract id.':
    'Core stamps no contract id; Acme’s gateway requires one on every response, and a root ' +
    'plugin is the only seam that reaches every module’s routes at once.',
  'worker:acme_overlay:acme-rebate-sweep':
    'Core runs no such queue; this one recomputes Acme’s rebate table nightly and is Acme’s ' +
    'own work on Acme’s own data.',
  'port-consumed:acme_overlay:orderReadPort':
    'Core owns the orders read model and publishes it as a port; Acme reads it rather than ' +
    'querying the tables, so a schema change behind the port does not reach this deployment.',
  'column-extension:acme_overlay:organizations':
    'Core keys an Organization by its own id; Acme’s ERP keys it by a code, kept in one declared ' +
    'column on the host so every Organization read can carry it.',
  'form-override:acme_overlay:organization.taxId':
    'Core labels the field "Tax ID"; Acme’s Polish buyers know it as NIP, and the label is the ' +
    'only thing this override changes.',
  'policy-participant:acme_overlay:organizations.moderation#vat-registered':
    'Core approves or holds a new business by its moderation setting alone; Acme also holds one ' +
    'that is not VAT-registered, because its finance team invoices only VAT payers.',
  'omission:core:blog':
    'Acme publishes its editorial content from its own CMS and ships no blog, so nothing in ' +
    'this deployment would ever create a post.',
};

export interface FixtureOptions {
  /** Overlay sources, defaulting to the whole-seam module above. */
  readonly sources?: readonly OverlaySource[];
  /** Owner map, defaulting to one that resolves every subject the fixture names. */
  readonly owners?: ReadonlyMap<string, string>;
  readonly rootSupplied?: ReadonlySet<string>;
  /** Route sources the composition serves; defaults to the one the fixture targets. */
  readonly routeSources?: readonly { file: string; text: string; moduleId: string | null }[];
  readonly reasons?: Readonly<Record<string, string>>;
  readonly decorationOrder?: Readonly<Record<string, readonly string[]>>;
  readonly omittedModules?: ReadonlyArray<{ moduleId: string; reason: string }>;
  readonly seams?: readonly string[];
  readonly overlayModules?: readonly string[];
}

const DEFAULT_OWNERS = new Map<string, string>([
  ['pricingService', 'price_lists'],
  ['orderReadPort', 'orders'],
  ['acmeRebateService', 'acme_overlay'],
  ['acmeRebatePort', 'acme_overlay'],
]);

/** The whole derivation over the fixture deployment — SC-008's instrument. */
export function fixtureDivergence(options: FixtureOptions = {}): DivergenceResult {
  const sources: readonly OverlaySource[] = options.sources ?? [
    {
      moduleId: 'acme_overlay',
      file: 'backend/src/apps/acme/modules/acme_overlay/backend.ts',
      text: FIXTURE_OVERLAY,
    },
    {
      moduleId: 'acme_overlay',
      file: 'backend/src/apps/acme/modules/acme_overlay/manifest.ts',
      text: FIXTURE_MANIFEST,
    },
  ];
  const routeSources = options.routeSources ?? [
    { file: 'modules/orders/routes.ts', text: FIXTURE_ROUTES, moduleId: 'orders' },
  ];
  const input: DivergenceInput = {
    deployment: 'acme',
    overlayRoot: 'backend/src/apps/acme/modules',
    overlayModules: options.overlayModules ?? ['acme_overlay'],
    sources,
    routes: routeIdentities(routeSources),
    owners: options.owners ?? DEFAULT_OWNERS,
    rootSupplied: options.rootSupplied ?? new Set(['commandBus', 'auditLogService']),
    actionOwners: new Map([['organization.create', 'organizations']]),
    // `specs/193-admin-form-extensions/` FR-070 — the owner of the field set
    // the override and the grant name.
    fieldSetOwners: new Map([['organization', 'organizations']]),
    // `specs/188-policy-points/` FR-016 — the point the participation and the grant name.
    policyPoints: new Map([['organizations.moderation', { owner: 'organizations', combiner: 'commutative' as const }]]),
    coreModules: new Set(['organizations']),
    declaration: {
      omittedModules: options.omittedModules ?? [
        { moduleId: 'blog', reason: FIXTURE_REASONS['omission:core:blog'] as string },
      ],
      decorationOrder: options.decorationOrder ?? {},
      reasons: options.reasons ?? FIXTURE_REASONS,
      formOverrideGrants: {
        organization: [
          { moduleId: 'pim_tax', packageName: '@acme/pim-tax', reason: 'The PIM tax package relabels the tax id field.' },
        ],
      },
      // `specs/188-policy-points/` FR-016 — a grant carries its reason inline.
      policyParticipantGrants: {
        'organizations.moderation': [
          {
            moduleId: 'acme_credit',
            packageName: '@acme/credit-check',
            reason: 'The credit bureau package holds a new business whose score is below the agreed threshold.',
          },
        ],
      },
    },
    seams: options.seams ?? moduleContextSeams(MODULE_CONTEXT_SOURCE),
  };
  return deriveDivergence(input);
}

/** Findings of one kind, as a count — the shape a red proof returns. */
export function fixtureFindings(kind: string, options: FixtureOptions = {}): number {
  return fixtureDivergence(options).findings.filter((finding) => finding.kind === kind).length;
}
