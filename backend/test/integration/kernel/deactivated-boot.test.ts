import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { effectiveState } from '../../../src/kernel/lifecycle/effective-state.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { deploymentRoot } from '../../../src/overlay/overlay-roots.js';

/**
 * The backend still boots with a module switched off (feature 072, D-40).
 *
 * `production-boot.test.ts` proves the deployment root boots with everything
 * on. This file proves the other half of Constitution XVII: switching a module
 * off is a supported, reversible operator action, so it must not be able to
 * stop the next start. It could — `composeApp()` read four gated ports at its
 * top level, one per deactivatable module, and `providePort` gates a port on
 * its owner's effective state at **resolution**. Flipping a module off on
 * `/platform/modules` therefore left the running process untouched and killed
 * the one after it: `composeApp()` threw `ModuleDisabledError`, `index.ts` made
 * that `process.exit(1)`, and with the API down the operator could not reach
 * the screen to undo their own change.
 *
 * D-39 added the mirror image, and it is the worse half. The four sites above
 * are a module reading somebody else's port at boot; the one added with it is a
 * **host** whose contribution registry was a gated port, so switching the *host*
 * off made every contributor's boot hook throw. Same crash, and a failure
 * message naming a module the operator never touched.
 *
 * **One composition, five deactivations.** The sites are independent — each reads
 * a name owned by exactly one module — so deactivating all five at once exercises
 * all five, and the presence assertions below name each one so a regression says
 * which. That matters: `production-boot.test.ts` states the budget, one
 * composition per suite run, and this is the second. Five would be six, for
 * nothing. The cost of sharing the boot is attribution: composition stops at the
 * first offending read, so every case fails together and names the module that
 * threw — the one reached first, not necessarily the only one broken.
 *
 * **What this covers and what it does not.** It covers what composition and
 * `buildServer` do when `effectiveState` answers "absent" — boot hooks, root
 * wiring, plugin bodies, the health route. It does **not** cover how that
 * answer is reached from PostgreSQL: `loadModulePresence` still runs for real
 * here, and the operator's write is then applied through
 * `registryCache.__setEnabledForTesting`, the seam whose own note says it counts
 * as a load. The settings-row → activation-value path is feature 073's, and
 * `packages/platform/src/kernel/lifecycle/activation-resolver.test.ts` owns it.
 */

/**
 * The operator axis: modules an operator can switch off from `/platform/modules`.
 *
 * The last one is D-39's half of the same property, and it is a **host** of a
 * contribution registry rather than a consumer of a port: `cms` owns the
 * registry `megamenu` pushes a scanner into. It was a `providePort` name
 * resolved from `ctx.onBoot`, so switching it off made *another* module's boot
 * hook throw `MODULE_DISABLED` during composition — the operator broke the next
 * start by switching off a module they were entitled to switch off, and the
 * failure named a module they had not touched. It is `ctx.di.register` now: a
 * table of inert descriptors is not a gate, and the behavioural seams beside it
 * (the CMS services) still are.
 *
 * `transactional_emails` was the second host here, and the larger one — seven
 * modules push their email defaults into its registry. It left this list with
 * issue #88: the module declares itself non-deactivatable, so `effectiveState`
 * forces its operator axis on whatever a Setting says and the state this file
 * simulates is one no operator and no CLI can reach. `emailDefaultsPort` stays
 * an ungated `ctx.di.register` — the reason in `transactional_emails/backend.ts`
 * is about the shape of a contribution seam, not about who may switch the host
 * off — and `cms` keeps that shape covered here. What replaced the coverage is
 * per-email: an operator switches an individual email off instead, which is
 * `test/integration/transactional_emails/per-email-activation.test.ts`.
 */
const DEACTIVATED = [
  'comparisons',
  'invoices',
  'credit_limits',
  'admin_actions',
  'cms',
  // Issue #90: the twelve `ctx.routes` bodies that still destructured their own
  // gated port. Ten were the named `WIRING_RESOLUTIONS_TO_DRAIN` inventory; two
  // more were invisible to the check until it learned to follow a module-local
  // cradle alias. Every one of them stopped the next start before this list
  // named it.
  'admin_notifications',
  'credentials',
  'payments',
  'promotions',
  'shipments',
  'webhooks',
  // Feature 074 gave this module an activation control it never had, which
  // moves it from the platform list below onto this one. The read it covers is
  // unchanged; what changed is who can produce the state.
  'mfa',
] as const;

/**
 * The platform axis, in the same boot — modules this deployment does not offer.
 *
 * **This list used to hold four more, and issue #258 took them off it.** `carts`,
 * `sales_channels`, `settings` and `taxes` arrived here from the operator list
 * with feature 074: they are core now, so `effectiveState` forces their operator
 * axis on whatever a Setting says, and seeding them as deactivated would have
 * simulated a state no operator and no CLI can reach. The platform axis was the
 * absence that stayed reachable, and the boot cases under them were real.
 *
 * That absence is now refused. A module whose manifest declares
 * `activation.nonDeactivatable` is required to be *present*, not merely
 * un-switch-off-able, and `composeModules` refuses a composition that lacks one
 * before the first module registers (`required-module-absent.test.ts`). All four
 * declare it, so seeding them platform-unavailable now simulates a state the
 * platform will not boot in — and a case asserting "composition succeeds with
 * `settings` absent" would be asserting the opposite of the ruling, from a
 * fixture that reached a state nothing can produce.
 *
 * **What that costs, and why it costs nothing.** Their entry here was justified
 * as preserving issue #90's coverage: modules reading `carts`' and `settings`'
 * gated ports at boot. Those reads cannot fail any more, and not by luck — the
 * gate has no "no" to give when its owner is required to be present, which is
 * the same derivation `check:port-catches` reports as `OWNER LOCKED` and
 * `check:entry-presence` uses to leave a locked module's boot hooks out of its
 * population. The coverage is not dropped, it is discharged.
 *
 * `blog` replaces them, because the axis itself still needs a case that is not
 * the tri-state one below: a module with an activation control, withdrawn on the
 * *platform* axis rather than the operator's, which is what
 * `module:disable blog` produces and what an operator's own choice must survive.
 *
 * `health_checks` used to be here for a second reason: it was the one module
 * declaring no activation block at all, so with its registry row gone it was
 * unknown to *both* axes — the tri-state's "not a module this deployment has",
 * which is a different answer from "installed and absent". D-229 dissolved it,
 * and `test/unit/_lifecycle/non-deactivatable-set.test.ts` now pins that class
 * as empty, so the case had no subject left and there is no second module to
 * hand it to. What went with it is only the tri-state's third answer; the
 * **health-route case at the bottom of this file survives and says more than it
 * did**, because the route it probes is now the platform's own and answers with
 * no module involved at all.
 */
const PLATFORM_UNAVAILABLE = ['blog'] as const;

const ALL_MODULE_IDS = REGISTERED_MANIFESTS.map((e) => e.manifest.id);

/**
 * Whether the mock below is simulating the absences yet.
 *
 * `false` for the warm-up boot in `beforeAll` — see the note there — and `true`
 * for the composition every case in this file is about.
 */
let simulatingAbsence = false;

/**
 * The operator's write, without a database.
 *
 * `composeApp()` loads presence from PostgreSQL before the first module
 * registers, so a state seeded before the call would simply be overwritten. The
 * real load still runs; this re-applies the two axes on top of it, exactly as
 * an operator who had flipped four activation Settings and disabled one module
 * would have left them.
 *
 * **It mocks the specifier `composition.ts` imports, and that is not a detail.**
 * A `vi.mock` key is a resolved module, so mocking
 * `../../../src/lifecycle/services/presence-load.js` intercepted this only while
 * the composition root reached that shim. `specs/115-lifecycle-container-move/`
 * Phase 6 re-pointed the root onto `@endora-commerce/platform/lifecycle` — a
 * different module record — and left this mock naming a file nothing under test
 * imports: the override stopped applying, silently, and three of this file's
 * nineteen cases went red on `master` (measured on this branch by restoring the shim
 * and the old key). Phase 7's rewrite is
 * the repair. If the root's specifier changes again, this key changes with it.
 *
 * **The key being right is not sufficient, which is how this broke a second
 * time.** A `vi.mock` reaches `composeApp` only if `composition/compose-app.ts`
 * is evaluated *after* the registration, and a `setupFiles` entry is evaluated
 * before every test file — so one that names
 * `@endora-commerce/platform/composition` binds the real `loadModulePresence`
 * into `composeApp` before this factory can exist.
 * `specs/110-instance-repository/` T119b put exactly that import in
 * `test/tenancy-setup.ts`, and three cases went red again with every module
 * present: the seeded absences never reached the composition.
 * `test/unit/harness/setup-file-imports.test.ts` is the guard, and
 * `applied the presence override` below is this file saying it in its own words.
 */
let overrideApplied = false;

vi.mock('@endora-commerce/platform/lifecycle', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@endora-commerce/platform/lifecycle')
    >();
  return {
    ...actual,
    loadModulePresence: async (
      opts: Parameters<typeof actual.loadModulePresence>[0],
    ): Promise<void> => {
      await actual.loadModulePresence(opts);
      if (!simulatingAbsence) return;
      const { registryCache: cache } =
        await import('../../../src/kernel/lifecycle/registry-cache.js');
      cache.__setEnabledForTesting(
        ALL_MODULE_IDS.filter((id) => !(PLATFORM_UNAVAILABLE as readonly string[]).includes(id)),
        { deactivated: [...DEACTIVATED] },
      );
      overrideApplied = true;
    },
  };
});

describe('the production composition root boots with modules switched off', () => {
  let composition:
    | Awaited<ReturnType<typeof import('../../../src/composition.js').composeApp>>
    | undefined;
  let app: FastifyInstance | undefined;
  let compositionError: unknown;
  const originalRole = process.env['BACKEND_ROLE'];

  beforeAll(async () => {
    // Asserted, not trusted — same reason as `production-boot.test.ts`: a
    // production boot pointed at the dev database would reconcile registry
    // rows, settings and i18n bundles into it.
    const url = process.env['DATABASE_URL'];
    expect(url, 'DATABASE_URL must be set by test/global-setup.ts').toBeTruthy();
    expect(new URL(url as string).pathname.replace(/^\//, '')).toMatch(/(^|_)test(_|$)/);

    // HTTP only, so this boot starts no queue consumers on the shared Redis.
    process.env['BACKEND_ROLE'] = 'api';

    const { composeApp } = await import('../../../src/composition.js');
    const { buildServer } = await import('@endora-commerce/platform/composition');

    // A **third** composition, against the budget `production-boot.test.ts`
    // states, and it buys a stated premise rather than another case.
    //
    // This file's subject is a platform that has run before and is now being
    // started with modules switched off. It used to get that for free: every
    // invocation shared one `b2b_test`, so by the time this file ran, some
    // other file had booted the platform and every module's one-time boot write
    // was already done. Since issue #189 a run starts from a freshly migrated
    // clone, and the premise has to be established rather than inherited —
    // otherwise this file passes or fails on which files ran before it, which
    // is the property that issue is about. Run alone against a fresh database
    // on the pre-#189 harness, it failed 19 of its 22 cases.
    //
    // It also names a hazard this file exists to prevent, now standing again:
    // `invoices` grandfathers its numbering pattern from a `ctx.onBoot` hook
    // (feature 078, D-95.3), the write goes through `settings`' port, and the
    // service rethrows `ModuleDisabledError` deliberately — "the write is the
    // whole point of the hook". So a **first** boot of a deployment that does
    // not install `settings` still dies in composition, exactly the D-40 shape
    // described at the top of this file. The warm-up makes that write happen
    // once, with everything present, which is what a real upgrade does; it does
    // not repair the first-boot case, and nothing here claims it does.
    simulatingAbsence = false;
    const warmup = await composeApp({ deploymentRoot: deploymentRoot() });
    await warmup.dispose();

    simulatingAbsence = true;
    try {
      composition = await composeApp({ deploymentRoot: deploymentRoot() });
      app = await buildServer({
        sessionCookieSecret: 'deactivated-boot-test-secret',
        openApi: {
          title: 'B2B Platform API',
          version: '0.0.0',
          serverUrl: 'http://localhost:3001',
        },
        modules: composition.modules,
        errorEnvelope: composition.errorEnvelope,
        apiInterceptors: composition.apiInterceptors,
      });
    } catch (err) {
      // Captured rather than thrown, so the failure reads as "the backend does
      // not start with `comparisons` off" instead of as a `beforeAll` crash
      // that reports every case as an error.
      compositionError = err;
    }
    // Importing the application through vitest takes most of this hook, 20 to
    // 30 seconds with both boots on an idle machine: at the suite's own limit.
  }, 120_000);

  afterAll(async () => {
    registryCache.stopFallbackRefresh();
    if (app) await app.close();
    if (composition) await composition.dispose();
    registryCache.__setEnabledForTesting(ALL_MODULE_IDS);
    if (originalRole === undefined) delete process.env['BACKEND_ROLE'];
    else process.env['BACKEND_ROLE'] = originalRole;
  });

  // First, because every case below is about a boot that was *told* the two
  // lists above are absent. If the override did not reach `composeApp`, the
  // presence cases report a platform that switches nothing off while the
  // platform is fine and the fixture is what is broken — which happened twice.
  it('applied the presence override the rest of this file rests on', () => {
    expect(
      overrideApplied,
      'the `loadModulePresence` override never ran, so nothing was switched off and the ' +
        'presence cases below are not statements about gating. Something evaluated ' +
        '`composition/compose-app.ts` before this file\'s `vi.mock` — a `setupFiles` entry ' +
        'naming `@endora-commerce/platform/composition` is the way that happens; see ' +
        'test/unit/harness/setup-file-imports.test.ts',
    ).toBe(true);
  });

  it('has every deactivated module genuinely absent, each for its own reason', () => {
    for (const moduleId of DEACTIVATED) {
      const presence = effectiveState.presence(moduleId);
      expect(presence?.platformAvailable, `${moduleId} platform axis`).toBe(true);
      expect(presence?.operatorActivated, `${moduleId} operator axis`).toBe(false);
      expect(effectiveState.isPresent(moduleId), `${moduleId} effective presence`).toBe(false);
    }
  });

  it('has every platform-unavailable module absent on the other axis', () => {
    for (const moduleId of PLATFORM_UNAVAILABLE) {
      const presence = effectiveState.presence(moduleId);
      expect(presence?.platformAvailable, `${moduleId} platform axis`).toBe(false);
      // The operator never said no — `blog` ships activated by default and no
      // Setting overrides it here — and the conjunction is still absent. That is
      // the two axes staying orthogonal, which is what makes withdrawing a
      // module on the platform axis a different state from an operator
      // switching it off, and the reason both lists exist in one boot.
      expect(presence?.operatorActivated, `${moduleId} operator axis`).toBe(true);
      expect(effectiveState.isPresent(moduleId), `${moduleId} effective presence`).toBe(false);
    }
  });

  for (const moduleId of DEACTIVATED) {
    it(`composes with \`${moduleId}\` deactivated`, () => {
      expect(compositionError, describeFailure(moduleId, compositionError)).toBeUndefined();
      expect(composition?.modules.length).toBeGreaterThan(0);
    });
  }

  for (const moduleId of PLATFORM_UNAVAILABLE) {
    it(`composes with \`${moduleId}\` platform-unavailable`, () => {
      expect(compositionError, describeFailure(moduleId, compositionError)).toBeUndefined();
    });
  }

  it('builds the server, so every module plugin body ran with them off', () => {
    expect(app).toBeDefined();
  });

  it('answers a request, which is what "the backend started" means', async () => {
    // And it answers from the platform itself (D-229). This used to be
    // `health_checks`' route, kept out of the gate by `ctx.ungatedRoutes` and
    // therefore answering while its own module was withdrawn — which is what
    // this case measured. The module is gone and the property is stronger: the
    // probe is registered by `composeApp`, so there is no module for a
    // withdrawal to take it away with. A boot with modules missing on both axes
    // still answers, and if it ever stops, gating has reached a route no
    // manifest declares.
    const health = await app!.inject({ method: 'GET', url: '/api/v1/_health' });

    expect(health.statusCode).toBe(200);
  });
});

function describeFailure(moduleId: string, err: unknown): string {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return (
    `\`${moduleId}\` being absent must not stop the next start — ` +
    `composeApp()/buildServer() threw, which index.ts turns into process.exit(1): ${message}`
  );
}
