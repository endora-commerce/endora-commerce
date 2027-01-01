// Module Lifecycle — feature 018 contract surface.
//
// Defines the on-disk-data shape every module's `manifest.ts` exports plus
// the registry-record shape persisted in `module_registrations`. The settings
// portion (per-module groups + settings) is delegated to feature 004's
// existing `ModuleSettingsManifestSchema`; this module wraps it with the
// outer module-level metadata (id, name, version, dependencies) and the
// lifecycle-hook type aliases.
//
// Hooks themselves are NOT validated by Zod (functions don't serialise
// through schemas); the loader attaches them from the manifest module's
// runtime exports as a separate step.

import { z } from 'zod';
import {
  ModuleSettingsManifestSchema,
  SurfaceFlagsSchema,
  settingCodeRe,
  type ModuleSettingsManifest,
  type SettingManifestEntry,
} from './settings.js';
import { KnownIconNameSchema, ModuleActionsManifestSchema } from './admin-actions.js';
import { modulePermissionDeclarationSchema } from './admin.js';
import { errorCodeRe } from './errors.js';
import { capabilityKeyRe } from './capabilities.js';
import { transactionalEmailManifestEntrySchema } from './transactional-emails.js';
import { BlockCategorySchema, BlockDefinitionSchema, blockNameRe } from './cms.js';
import { EnvironmentInputSchema } from './environment-inputs.js';
import { HookableActionDeclarationSchema, hookableActionRe } from './command-hooks.js';
import { moduleMergeDeclarationSchema } from './record-merge.js';
import {
  POLICY_POINT_ID_RE,
  PolicyContributionDeclarationSchema,
  PolicyPointDeclarationSchema,
  type PolicyCombiner,
} from './policy-points.js';
import {
  CommandMiddlewareDeclarationSchema,
  assertCommandMiddlewareRules,
  type CommandMiddlewarePhase,
} from './command-middleware.js';
import {
  AdminFormDeclarationSchema,
  FieldOverrideSchema,
  FieldSetDeclarationSchema,
  InputControlDeclarationSchema,
  MAX_FORM_OVERRIDES_PER_MODULE,
  assertAdminFormManifestRules,
  fieldSetIdRe,
  type FieldOverrideKind,
} from './admin-forms.js';

// ---------------------------------------------------------------------------
// Identifier / version regexes
// ---------------------------------------------------------------------------

/**
 * Module identifier — must equal the manifest file's parent folder name.
 * Two-character ids are allowed (e.g. `_lifecycle` after underscore allowance).
 * Underscore-prefixed ids are reserved for platform-internal modules
 * (constitutional exemption alongside `auth` and `example`).
 */
export const moduleIdRe = /^_?[a-z][a-z0-9_]*$/;

/** Semver-lite — `MAJOR.MINOR.PATCH` plus an optional `-prerelease` suffix. */
export const moduleVersionRe = /^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/;

// ---------------------------------------------------------------------------
// Module manifest
// ---------------------------------------------------------------------------

/**
 * Per-module Admin UI translation declaration (feature 019).
 * When present, the lifecycle install hook reads
 * `<modulePath>/<bundlesDir>/<lang>.json` for every supported Admin UI
 * language and registers the bundle into `translation_bundles`. Default
 * `bundlesDir` is `'i18n'` — every module that ships translations is
 * expected to follow this convention.
 *
 * `overridesDir` (spec 206) — **overlay modules only**: a directory of
 * `<namespace>.<language>.json` files, flat `key → string`, plural groups as
 * suffixed keys, laid over the owning module's bundle at instance scope. A
 * core or package manifest declaring it is refused at composition
 * (`I18N_OVERRIDES_NOT_OFFERED`); that check is the lifecycle's, not this
 * schema's, because only composition knows how a module was discovered.
 */
export const ModuleI18nManifestSchema = z.object({
  bundlesDir: z.string().min(1).default('i18n'),
  overridesDir: z.string().min(1).optional(),
});
export type ModuleI18nManifest = z.infer<typeof ModuleI18nManifestSchema>;

/**
 * Per-module documentation declaration (feature 100 / roadmap F12).
 *
 * The same shape as {@link ModuleI18nManifestSchema} and for the same reason: a
 * directory at the **package root**, in the package's `files` list, with no
 * `exports` subpath, located by joining `dir` to `dirname(manifestPath)`. The
 * anchor is the platform's, so nothing in the module names a package, a
 * repository root or a build directory in order to find its own pages
 * (`specs/100-module-owned-documentation/contracts/module-documentation-layer.md`
 * R2.1–R2.3).
 *
 * A declared directory that is not on disk is a **refusal**, naming the module —
 * never "this module ships no documentation". That distinction is the whole of
 * the repair `backend/src/manifest-locations.ts` was written for: the `_i18n`
 * boot reconciler logs and skips an absent bundles directory, so a packaged
 * module rendered every palette entry as a raw key with no error anywhere.
 */
export const ModuleDocsManifestSchema = z.object({
  /** The directory, relative to the module's own root. */
  dir: z.string().min(1).default('docs'),
});
export type ModuleDocsManifest = z.infer<typeof ModuleDocsManifestSchema>;

/**
 * `docs: false` — this module ships no documentation, deliberately.
 *
 * **Absent and `false` are not the same state**, and the documentation check
 * distinguishes them: absent is a module nobody has decided about, `false` is a
 * decision. The argument is `check:bundle-pairing`'s, one population over — a
 * universal obligation over a population where some members legitimately owe
 * nothing is repaired by empty files whose only effect is to make a check pass.
 * Some modules are infrastructure other modules consume and may honestly
 * document nothing.
 */
export const ModuleDocsDeclarationSchema = z.union([ModuleDocsManifestSchema, z.literal(false)]);
export type ModuleDocsDeclaration = z.infer<typeof ModuleDocsDeclarationSchema>;

// ---------------------------------------------------------------------------
// Per-module demo data (feature 113, `contracts/module-demo-data-layer.md` §1)
// ---------------------------------------------------------------------------

/**
 * What a module's demo body is handed.
 *
 * One field, deliberately. The body gets its module's own composed
 * `ModuleContext` and nothing else: everything it wants an operator to read
 * comes back in {@link DemoSeedResult}, which the runner formats once (§3.7),
 * so there is no `out`/`err` pair here and a body must not reach for
 * `process.stdout`. That is the difference from {@link ModuleCliCommandContext},
 * which injects both because a command's output *is* its result.
 *
 * `Ctx` is a type parameter for the reason {@link ModuleCliCommand}'s is: a
 * module names `ModuleContext` from `@endora-commerce/platform/kernel`, and the
 * contracts package may not. A declaration reaching the host is typed
 * `ModuleDemoManifest<never>` — the schema's inference — and every module's
 * `ModuleDemoManifest<ModuleContext>` is assignable to it, so the host casts
 * once at the invocation, exactly as `collectModuleCommands` does.
 */
export interface ModuleDemoContext<Ctx = unknown> {
  /** The module's own composed `ModuleContext`. */
  ctx: Ctx;
}

/**
 * One line of a module's per-module accounting.
 *
 * `entity` is the class name the module wrote, in the module's own words; the
 * runner neither derives nor validates it. Structured rather than free text
 * because it is the only way SC-007's idempotence is assertable without
 * diffing a database: seeding twice must report the same counts.
 */
export interface DemoEntityCount {
  readonly entity: string;
  readonly count: number;
}

/**
 * A sign-in detail the demo created, printed by the runner at the end of a run.
 *
 * Structured rather than a sentence in `notes` so the runner formats it once
 * and a client's scaffolded composition does not have to know how the platform
 * lays credentials out.
 */
export interface DemoCredential {
  readonly label: string;
  readonly value: string;
}

/** What a module's `seed` reports. Never a throw-or-succeed (§3.7). */
export interface DemoSeedResult {
  readonly created: readonly DemoEntityCount[];
  readonly credentials?: readonly DemoCredential[];
  /** What this module chose not to do, and why. */
  readonly notes?: readonly string[];
}

/** What a module's `reset` reports. */
export interface DemoResetResult {
  readonly removed: readonly DemoEntityCount[];
  readonly notes?: readonly string[];
}

/**
 * The demo declaration a module carries in its `manifest.ts` (§1.3).
 *
 * ## The body is reached by a relative `await import()`, never a top-level one
 *
 * §1.4, and it is `cliCommands`' rule for `cliCommands`' reason: a manifest is
 * loaded by every process that composes the platform — and by the check scripts
 * and `src/db/configured-migrations.ts`, which import the generated index — so a
 * demo body imported at the top of `manifest.ts` is a service graph pulled into
 * all of them. Write it as
 *
 * ```ts
 * const demo: ModuleDemoManifest<ModuleContext> = {
 *   summary: 'A demo warehouse and stock for the seeded products.',
 *   seed: async (context) => (await import('./backend/demo/seed.js')).seedDemo(context),
 *   reset: async (context) => (await import('./backend/demo/reset.js')).resetDemo(context),
 * };
 * ```
 *
 * and pass it to `defineModuleManifest`. The typed `const` is what gives the
 * author `context.ctx: ModuleContext`; declared inline the parameter infers
 * from the schema and is `never`.
 *
 * A relative import inside the package lands in `dist` through the existing
 * emit, so this declaration needs **no `exports` subpath, no `files` entry and
 * no change to the manifest generator** (§1.5).
 *
 * ## What a body may do
 *
 * §2.1–§2.2: write only tables its own module owns, read no other module's
 * table, resolve no other module's port, import from no other module's package.
 * Wiring that spans modules is a composition and belongs to the instance
 * (§5, D-209) — `megamenu`'s demo menu mirroring `catalog`'s demo categories is
 * the measured case, and `megamenu` does not declare `catalog`.
 */
export interface ModuleDemoManifest<Ctx = unknown> {
  /**
   * One line of English prose: what this module contributes to the demo. The
   * runner prints it per module (§3.7).
   */
  summary: string;
  /** Create this module's demo rows. Idempotent by contract (§2.4). */
  seed(context: ModuleDemoContext<Ctx>): Promise<DemoSeedResult>;
  /**
   * Withdraw exactly what {@link ModuleDemoManifest.seed} created, and nothing
   * an operator created (§2.5).
   *
   * Separate from `seed` rather than a flag on it, because FR-007's guarantee
   * is per module and a flag makes one function answer two questions.
   */
  reset(context: ModuleDemoContext<Ctx>): Promise<DemoResetResult>;
  /**
   * Module ids this module's demo prefers to run after — **advisory** (§4.3).
   *
   * `permissions[].requires`' shape under D-175, chosen for the same reason:
   * the field carries a coupling the dependency graph cannot express and the
   * graph must not be widened to express it. Nothing else reads it, it puts no
   * module in `dependencies`, it creates no lifecycle edge, it does not stand
   * in the way of an operator switching the named module off, and it changes no
   * migration order. An entry naming a module that is not installed orders
   * nothing and is not a finding (§4.4).
   *
   * It is deliberately not spelled `dependsOn`, `requires` or `dependencies`:
   * the name has to be unmistakably not the lifecycle one.
   */
  after?: readonly string[] | undefined;
  /**
   * The package this module's demo data lives in — **the escape hatch** (§6,
   * D-5), and a package **name as a string**, never an `import` specifier.
   *
   * ## Why a string, and it is measured rather than stylistic
   *
   * A module package's `package.json` is generated
   * (`backend/scripts/lib/module-package-manifest.ts`), and `peerNamesOf`
   * records every specifier `namedSpecifiers` yields **with no filter on kind**
   * — a walk that recognises `dynamic-import`
   * (`packages/cli/src/lib/specifiers.ts`, `callee.kind ===
   * ts.SyntaxKind.ImportKeyword`). So a literal
   * `await import('@endora-commerce/mod-<id>-demo')` written anywhere in the
   * module's sources is emitted as a **required** peer, and pnpm then installs
   * the demo package for every client — the exact opposite of what this field
   * is for. Both halves re-verified against those two files on 2026-09-09.
   *
   * The name is therefore resolved by the **runner**, whose resolution the
   * specifier walk does not read. It is the same reason `cliCommands` keeps its
   * body behind a relative `await import()` rather than a top-level one.
   *
   * ## What a runner owes it
   *
   * §6.3 requires three answers and forbids collapsing the second into the
   * third: *resolvable and loads* — this module's demo data is the package's;
   * *not resolvable* — reported by name as **not installed**, the module
   * contributes nothing and the run continues; *resolvable and fails to load* —
   * a failure, per §3.8. §6.4 requires the probe to happen **before** the
   * import, because a bare `catch` around both turns a broken demo package into
   * a silent "not installed", which is the fail-open shape
   * `check:port-catches` refuses one seam over.
   *
   * `packages/platform/src/demo/{packages,runner}.ts` answer all three
   * (feature 113, T235). The probe is `require.resolve`, which does not
   * evaluate; the import is a separate call, in the one `try` whose `catch`
   * re-throws unconditionally as `DemoRunFailedError`.
   *
   * ## What the package owes back
   *
   * It exports **`demo`**: an object with a `summary` string and `seed` and
   * `reset` functions — the shape declared here, minus the two fields that stay
   * the module's. When it loads it *replaces* this declaration's `summary`,
   * `seed` and `reset`, which it must, because §6.2 bars the module's own
   * sources from naming the package at all and a declared body therefore could
   * not reach the data. `after` is **not** read from the package: ordering is
   * decided from the declarations before anything is loaded, so a package's own
   * would arrive after the sequence it wants to change.
   */
  package?: string | undefined;
}

/**
 * A function value the schema accepts by kind.
 *
 * `z.custom` rather than `z.function()`: Zod v4's function schema builds a
 * validating *wrapper*, and this field must pass the author's own closure
 * through by reference — the runner calls it, and a copy would be a second
 * function nothing else in the tree holds.
 */
function demoBodySchema<T>(field: 'seed' | 'reset'): z.ZodType<T> {
  return z.custom<T>((value) => typeof value === 'function', {
    message:
      `demo.${field} must be a function. The body is reached by a relative ` +
      `\`await import()\` from the declaration (contract §1.4), never by a path ` +
      'the platform is expected to guess.',
  });
}

export const ModuleDemoManifestSchema = z.object({
  summary: z.string().min(1).max(200),
  seed: demoBodySchema<ModuleDemoManifest<never>['seed']>('seed'),
  reset: demoBodySchema<ModuleDemoManifest<never>['reset']>('reset'),
  after: z.array(z.string().regex(moduleIdRe)).readonly().optional(),
  // §6.1. A **name**, so the schema is `z.string()` and deliberately carries no
  // scope or prefix rule: `@endora-commerce/mod-<id>-demo` is this repository's
  // convention and a third-party module's demo package is named by its author.
  // A pattern here would be a derived fact written down (D-100) that answers
  // wrongly for the first package that is not ours.
  package: z.string().min(1).optional(),
});

/**
 * `demo: false` — this module has nothing to demonstrate, deliberately.
 *
 * **Absent and `false` are not the same state** (§1.2). It is
 * {@link ModuleDocsDeclarationSchema}'s rule and it exists for the same reason:
 * a universal obligation over a population where some members legitimately owe
 * nothing is repaired by empty files whose only effect is to make a check pass.
 * `pim_connector` and `email` genuinely have nothing to show.
 */
export const ModuleDemoDeclarationSchema = z.union([
  ModuleDemoManifestSchema,
  z.literal(false),
]);
export type ModuleDemoDeclaration = z.infer<typeof ModuleDemoDeclarationSchema>;

/**
 * Operator-activation declaration — feature 073, Constitution XVII.
 *
 * The second of the two orthogonal presence axes. Platform availability lives
 * in `module_registrations` and is owned by whoever operates the deployment;
 * this block declares the *business* operator's control, which is an ordinary
 * `Setting` row reconciled from the manifest.
 *
 * It used to sit beside a `license` tier, and the two were kept apart because
 * conflating a build-time entitlement with a runtime toggle would make an
 * operator's switch look like a licensing decision. That tier is gone (D-194
 * removed the edition meta-packages it existed for), so activation is now the
 * only presence declaration a manifest carries.
 *
 * Exactly one of the two forms is valid — enforced in `defineModuleManifest`
 * rather than by the schema, because a Zod union of two non-strict objects
 * accepts a value carrying both.
 */
export const ModuleActivationSchema = z.union([
  z.object({
    /**
     * The Setting that holds the operator's choice. Declared rather than
     * derived so a module that already ships an ad-hoc control (`blog.enabled`
     * and friends) can adopt it instead of growing a second switch.
     */
    settingCode: z.string().regex(settingCodeRe),
    /** Applies when the operator has never chosen. Asserted, never assumed. */
    default: z.boolean(),
    /**
     * The module keeps customers' personal data while it is switched off. Its
     * own erasure work is gated by presence like everything else it runs, so it
     * registers the erasure of anonymised accounts with `ctx.erasurePass`, which
     * the platform runs once a day while the module is off; what it keeps for a
     * set period waits until it is on again
     * (`specs/conventions/module-activation.md`). Declared so the switch-off
     * confirmation on `/platform/modules` can say so for this module and no
     * other, without a list of ids in the screen. Absent means it does not.
     */
    keepsPersonalDataWhileOff: z.literal(true).optional(),
  }),
  z.object({
    /** The platform cannot run without this module. */
    nonDeactivatable: z.literal(true),
    /** Operator-facing sentence rendered next to the locked control. */
    reason: z.string().min(1).max(200),
  }),
]);
export type ModuleActivation = z.infer<typeof ModuleActivationSchema>;

/**
 * A runtime dependency the declaring module deliberately keeps out of
 * `dependencies` — feature 073, Amendment A1.
 *
 * The two are not two spellings of one thing. `dependencies` is read by the
 * **topological install order** (`db/migration-order.ts`, the lifecycle's
 * `ModuleDepGraph`), and a mutual pair declared there closes a cycle that fails
 * the build: `addresses` must install after `organizations` because every
 * stored address is organization-scoped, so `organizations` cannot also declare
 * `addresses`, however real the port edge is. Withholding the declaration used
 * to make the edge invisible to everything else too — the flip-time refusals
 * saw no reason to stop an operator switching the owner off underneath a live
 * resolver.
 *
 * So the edge is declared here instead: **read by the gating and refusal
 * graph, ignored by the install order.** That is the whole trade, stated in the
 * manifest that makes it rather than in a build script's constant, so a
 * refusal and a CI check cannot drift apart on which edges exist.
 */
export const ModuleAcknowledgedDependencySchema = z.object({
  /** The module that owns the port. */
  moduleId: z.string().regex(moduleIdRe),
  /** The container registration name this module resolves, e.g. `addressService`. */
  port: z.string().min(1),
  /** Why the edge cannot be declared in `dependencies` — the cycle, spelled out. */
  reason: z.string().min(1).max(800),
});
export type ModuleAcknowledgedDependency = z.infer<
  typeof ModuleAcknowledgedDependencySchema
>;

/**
 * An edge that is real to the container but does not bind the operator — D-44.
 *
 * `dependencies` is read as three claims at once: install-and-migration order,
 * "the container resolution is declared", and "an operator may not switch the
 * owner off underneath me". `acknowledgedDependencies` withdraws the first.
 * This withdraws the third, and only the third: a module declares here that it
 * reads a name `moduleId` owns and that it has a defined behaviour when
 * `moduleId` is not there, so the flip-time refusal has nothing to protect.
 *
 * Read by `check-port-dependencies.ts`, which needs the ownership claim and
 * nothing else, and — when the deactivation-consequence dialog ships — by
 * `/platform/modules`, which renders {@link whenAbsent}. Read by **nothing
 * else**: not `ModuleDepGraph`, not `db/migration-order.ts`, and not
 * `ModuleGatingGraph` in either direction. A cross-module foreign key therefore
 * still forces a `dependencies` entry, and `fk-dependency-drift.test.ts` still
 * fails for one declared here instead.
 *
 * The three kinds are the three ways an edge can exist without the bind bit:
 *
 *  - **`contributes-to`** — the declaring module pushes an inert descriptor
 *    into `moduleId`'s ungated registry at boot. It has no failure mode in
 *    either direction: an absent contributor's descriptor is filtered by the
 *    host at enumeration, and an absent host's registry is a table nobody
 *    walks. `whenAbsent` is forbidden, because nothing degrades.
 *  - **`degrades-without`** — the declaring module reads an answer from
 *    `moduleId`, checks presence before it does, and keeps working with less.
 *    `whenAbsent` is required and states that behaviour, which is what an
 *    off-state test for the edge is held to.
 *  - **`refuses-without`** — the declaring module reads a **gated port**, has
 *    no fallback for it, and lets the 503 `MODULE_DISABLED` refusal reach the
 *    caller. The operation stops; the rest of the declaring module keeps
 *    working; the owner's activation control keeps working. `whenAbsent` is
 *    required and names **what** refuses, because that is the whole payload:
 *    the deactivation-consequence ledger classifies the edge `fails-closed`
 *    and the operator's confirmation dialog renders this sentence.
 *
 * The third kind was an omission rather than a narrowing, and it is worth
 * saying why, because the gap is invisible from the manifest side. A read with
 * no fallback had only one spelling — `dependencies` (or
 * `acknowledgedDependencies`) — and both carry the bind, so a dependent that
 * cannot itself be switched off turned the *owner's* activation control into a
 * dead switch: the operator flips it, the flip-time refusal names a module
 * that will never go away, and nothing happens. That is a worse answer than
 * either alternative, since a control that lies is not a control. So the
 * missing spelling is "refuse, and do not bind", which is what this kind is;
 * the outcome it produces (`fails-closed`) has been in the ledger's vocabulary
 * since feature 074 and was reachable only for edges that also bound.
 *
 * **The half of the claim about the owner's control is already unspellable**,
 * and it is worth knowing where: rule 2 of `assertNonBindingRules` refuses any
 * non-binding edge whose target the same manifest also names in
 * `dependencies` or `acknowledgedDependencies` — one edge, one claim, in one
 * place. So a `refuses-without` entry cannot sit beside the bind it denies;
 * a module that wants both is telling the operator two things at once and is
 * refused before the ledger ever sees it. `check-port-dependencies.ts` re-
 * derives the same fact from the manifests as a second net, for a manifest
 * built without this helper.
 *
 * The other two halves are the check's alone, because both are properties of
 * the *tree* rather than of the manifest: the name is registered with
 * `di.providePort` (an ungated registration has no refusal to propagate), and
 * the resolution happens at call time (a gated port resolved at boot stops the
 * next start rather than one request — the ledger's
 * `gated-port-before-first-request`, which is assigned before any declaration
 * is consulted and which no entry can therefore rescue).
 *
 * The fourth quadrant — order without bind — stays deliberately unspellable
 * (Constitution IV). An edge that needs both goes back to `dependencies`, and
 * the bind comes back with it.
 */
export const ModuleNonBindingDependencySchema = z.object({
  /** The module that owns the registration. */
  moduleId: z.string().regex(moduleIdRe),
  /** The container registration name, e.g. `promptActionToolRegistry`. */
  name: z.string().min(1),
  kind: z.enum(['contributes-to', 'degrades-without', 'refuses-without']),
  /**
   * `degrades-without` and `refuses-without` only: what stops working, and for
   * the second, what refuses. Rendered beside the control.
   */
  whenAbsent: z.string().min(1).max(200).optional(),
  reason: z.string().min(1).max(800),
});
export type ModuleNonBindingDependency = z.infer<
  typeof ModuleNonBindingDependencySchema
>;

/**
 * One module a deployment knowingly does not ship — D-101's declared escape.
 *
 * A deployment may compose fewer modules than its manifests declare; what it may
 * not do is arrive there silently, so the omission is declared in a committed,
 * reviewed file (`backend/src/apps/<deployment>/divergence.ts`) and the boot
 * refuses an omission that is not in it — or an entry for a module the
 * deployment does ship, which is the same ledger read the other way.
 *
 * This is `ReducedDeploymentDeclaration` under its own name (D-205), and it is
 * unchanged in substance: a module id, and a reason long enough to be an
 * argument. What changed is where it sits — inside
 * {@link DeploymentDivergenceDeclarationSchema}'s `omittedModules`, beside the
 * other two things a deployment declares about itself.
 */
export const OmittedModuleSchema = z.object({
  /** The module this deployment does not ship. */
  moduleId: z.string().regex(moduleIdRe),
  /**
   * Why — in prose, and long enough to be an argument. "We do not need it" is
   * not a reason; what the deployment does instead of the capability is.
   */
  reason: z.string().min(20).max(800),
});
export type OmittedModule = z.infer<typeof OmittedModuleSchema>;

/**
 * One installed third-party package admitted to one policy point
 * (`specs/188-policy-points/` FR-023, ruling D-295 item 5, research R-12).
 *
 * Named by its module id **and** its installed package name, and both must
 * match the composed entry (`specs/189-command-middleware/contracts/module-origin.md`
 * §5.3), so an npm alias cannot borrow another package's grant. One entry
 * covers every participant that module declares for the point, and nothing
 * else. The reason is inline, as an omission's is, because the report cannot
 * derive a package's participation: the grant is the only record of it.
 */
export const PolicyParticipantGrantSchema = z
  .object({
    /** The granted package's module id (its `endora.id`). */
    moduleId: z.string().regex(moduleIdRe),
    /** Its installed `package.json` `name`, scoped or not. */
    packageName: z.string().min(1),
    /** Why this deployment lets it take part — the review sentence. */
    reason: z.string().min(20).max(800),
  })
  .strict();
export type PolicyParticipantGrant = z.infer<typeof PolicyParticipantGrantSchema>;

/**
 * Everything a deployment declares about how it means to differ from core.
 *
 * `backend/src/apps/<deployment>/divergence.ts`, exporting `divergence`. The
 * file was `reduced-deployment.ts` until it grew past omissions (D-205):
 * *reduced* encodes a direction that is wrong for an addition, wrong for a
 * substitution and wrong for an ordering, while `divergence` is already the
 * word the generator's own header uses for the derived artefact beside it.
 *
 * The shape lives here rather than in `_lifecycle` because the file carrying it
 * belongs to a **deployment**, and a deployment naming a module's internals is
 * the coupling that outlives the module.
 *
 * **It holds judgement, ordering and prose — never population.** The single test
 * for a field is whether the platform can derive it: the deployment's module
 * list is the overlay walk's answer and the divergences themselves are the
 * report's, so neither belongs here
 * (`specs/107-override-report-and-ladder/contracts/deployment-declaration.md` §5).
 *
 * Every field defaults to empty (or is optional), so a declaration that leaves one out means
 * "none of these" rather than "unparseable" — the reading an absent file already
 * gets. A deployment that diverges by nothing still ships the file with all
 * fields written out, because the mechanism is easier to find than to remember.
 */
export const DeploymentDivergenceDeclarationSchema = z.object({
  /** The modules this deployment does not ship. D-101, unchanged in substance. */
  omittedModules: z.array(OmittedModuleSchema).default([]),
  /**
   * Wrapping order, per registration name, for a name more than one of this
   * deployment's overlay modules decorates — innermost first.
   *
   * **Checked, never applied.** The composer emits modules in its own order and
   * drains decorations once; this declares that the resulting order was the
   * intended one, and a composition that disagrees refuses. Making the
   * declaration authoritative would put a hand-written array in front of the
   * composer's topological emission, which is two orderings of one thing waiting
   * to disagree.
   *
   * Only a deployment's own overlay modules can appear here: a core module and
   * an installed package may not decorate a name they do not own (D-156.4,
   * narrowed by D-296 for the four guard seams only — `GUARD_SEAM_REGISTRATIONS`
   * — which an overlay may decorate in 0.113.0 with a warning and not from
   * 0.114.0), so every ambiguity this can resolve is between two of them.
   *
   * Nothing reads it yet — the supply is P4 of
   * `specs/107-override-report-and-ladder/`.
   */
  decorationOrder: z
    .record(z.string().min(1), z.array(z.string().regex(moduleIdRe)).min(1))
    .default({}),
  /**
   * One sentence per divergence the platform derives, keyed by the derived
   * entry's own key — `<kind>:<module>:<subject>`, never a path and never a
   * line.
   *
   * A flat map rather than a reason field on a per-kind array, and the
   * difference is structural rather than stylistic: a map can only ever
   * *answer*. So the declaration cannot add a divergence the derivation did not
   * find, nor hide one it did — the population is the report's and the judgement
   * is this.
   *
   * The key's grammar is checked where the population it keys into exists;
   * nothing reads this yet — the report is P2 of
   * `specs/107-override-report-and-ladder/`.
   */
  reasons: z.record(z.string().min(1), z.string().min(20).max(800)).default({}),
  /**
   * Execution order, per hookable action, for command-hook modules that no
   * manifest dependency orders (`specs/176-command-hooks-outbox/` FR-014, OD-1).
   *
   * Two hook modules on one action and phase with no dependency path between
   * them refuse composition (`UnorderedCommandHooksError`) unless the
   * deployment names both here, first runs first. An entry that contradicts a
   * dependency path is refused too (`CommandHookOrderContradictionError`): the
   * dependency graph is the order, and this only breaks ties it leaves open.
   * It is the deployment's to own because two independent instance packages
   * must not be made to depend on each other just to be ordered.
   *
   * Optional rather than defaulted, unlike the three fields above: it arrived
   * after instances had scaffolded a typed `divergence.ts`, and a defaulted
   * field is a required member of the inferred type — an upgrade would have
   * turned every such file into a type error for a field it does not need.
   * Absent means `{}`.
   */
  commandHookOrder: z
    .record(z.string().regex(hookableActionRe), z.array(z.string().regex(moduleIdRe)).min(2))
    .optional(),
  /**
   * Execution order for `admit` command middleware from modules that no
   * manifest dependency orders (`specs/189-command-middleware/` FR-031,
   * `contracts/command-middleware-api.md` §6): module ids, first runs first.
   *
   * Two such modules whose action filters can match a common action refuse
   * composition (`UnorderedCommandMiddlewareError`) unless both are named here.
   * An entry that contradicts a dependency path is refused
   * (`CommandMiddlewareOrderContradictionError`), and so is one naming a module
   * that contributes no `admit` (`StaleCommandMiddlewareOrderError`). One list
   * rather than one per action: middleware is not attached to an action.
   * `observe` middleware is never ordered.
   *
   * Optional rather than defaulted, for the reason `commandHookOrder` gives.
   * Absent means `[]`.
   */
  commandMiddlewareOrder: z.array(z.string().regex(moduleIdRe)).min(2).optional(),
  // `specs/193-admin-form-extensions/` — kept last, in its own block.
  /**
   * Which installed packages (origin `package`) may override fields of which
   * field set (`specs/193-admin-form-extensions/` FR-051, ruling D-300.2,
   * `contracts/field-overrides.md` §4): field-set id → grants.
   *
   * A permission, not an origin: the package stays `package`, nothing carries
   * over to another field set, and a grant matches on the module id **and** the
   * installed package name (`specs/189-command-middleware/contracts/module-origin.md`
   * §5). Composition refuses a grant naming an unknown field set or module, a
   * module that is not a package, or a mismatched package name
   * (`InvalidFormOverrideGrantError`). A grant nothing of its package uses is
   * refused by `check:admin-forms` / `endora generate` (`unused-grant`), which
   * see both overrides and behaviours (owner ruling of 2026-12-01, #2098).
   *
   * Optional rather than defaulted, for the reason `commandHookOrder` gives.
   * Absent means `{}`.
   */
  formOverrideGrants: z
    .record(
      z.string().regex(fieldSetIdRe),
      z
        .array(
          z.strictObject({
            moduleId: z.string().regex(moduleIdRe),
            packageName: z.string().min(1),
            // The same cap as `FieldOverride.reason` (D-300.16).
            reason: z.string().min(1).max(280),
          }),
        )
        .min(1),
    )
    .optional(),
  // `specs/188-policy-points/` — kept last, in its own block.
  /**
   * Execution order, per `chain` policy point, for contributing modules of one
   * origin tier that no manifest dependency orders (`specs/188-policy-points/`
   * FR-006, research R-4): module ids, first runs first.
   *
   * Contributors run in origin tiers — `core`, then `package`, then
   * `deployment` — and this only breaks ties **within** a tier. Composition
   * refuses an entry for a `commutative` point (`PolicyOrderOnCommutativePointError`),
   * one naming modules of two tiers, and one that contradicts a dependency
   * path (`PolicyOrderContradictionError`).
   *
   * Optional rather than defaulted, for the reason `commandHookOrder` gives.
   * Absent means `{}`.
   */
  policyOrder: z
    .record(z.string().regex(POLICY_POINT_ID_RE), z.array(z.string().regex(moduleIdRe)).min(2))
    .optional(),
  /**
   * Which installed third-party packages (origin `package`) may take part in
   * which policy point (`specs/188-policy-points/` FR-013, FR-023, ruling
   * D-295 item 5): point id → grants. See {@link PolicyParticipantGrantSchema}.
   *
   * A permission, not an origin: the package stays `package`, it still cannot
   * decorate, and nothing carries over to another point (FR-025). Composition
   * refuses a package participant with no grant for its point
   * (`PackagePolicyParticipantNotGrantedError`), and a grant naming an unknown
   * point or module, a module that is not a package, a mismatched package
   * name, or a package declaring no participation for the point
   * (`InvalidPolicyParticipantGrantError`).
   *
   * Optional rather than defaulted, for the reason `commandHookOrder` gives.
   * Absent means "no package takes part anywhere".
   */
  policyParticipantGrants: z
    .record(z.string().regex(POLICY_POINT_ID_RE), z.array(PolicyParticipantGrantSchema).min(1))
    .superRefine((value, ctx) => {
      for (const [pointId, grants] of Object.entries(value)) {
        const seen = new Set<string>();
        grants.forEach((grant, index) => {
          if (seen.has(grant.moduleId)) {
            ctx.addIssue({
              code: 'custom',
              path: [pointId, index, 'moduleId'],
              message: `module "${grant.moduleId}" is granted twice for "${pointId}"; one entry covers every participant it declares for the point`,
            });
          }
          seen.add(grant.moduleId);
        });
      }
    })
    .optional(),
})
  // These eight fields — `omittedModules`, `decorationOrder`, `reasons`,
  // `commandHookOrder`, `commandMiddlewareOrder`, `formOverrideGrants`,
  // `policyOrder` and `policyParticipantGrants` — are the whole vocabulary, so
  // a ninth is a typo — and a
  // mistyped field name under a lenient object is silently stripped, which
  // reads as "this deployment declares nothing" for a file whose author wrote
  // a declaration. Refusing it names the key. A deployment that writes a field
  // an older platform does not know is refused by that platform, which is
  // correct: it would otherwise run without the order it declared.
  .strict();
export type DeploymentDivergenceDeclaration = z.infer<
  typeof DeploymentDivergenceDeclarationSchema
>;

/**
 * One kind of divergence a deployment's tree can hold
 * (`specs/107-override-report-and-ladder/data-model.md` §2.3).
 *
 * Sixteen. Eleven are one seam of `ModuleContext` each — nine read off the
 * members themselves (`command-middleware`, `ctx.commandMiddleware`, is the
 * ninth: `specs/189-command-middleware/` FR-034), plus `port-consumed` (which is
 * `lazyPort` over the cradle rather than a member) and `omission` (which comes
 * from the declaration and from no seam at all). The twelfth, `column-extension`, is a module's
 * `defineColumnExtension(…)` declaration on a table another module owns
 * (`specs/190-overlay-full-modules/` FR-047) — exported schema rather than a
 * seam call, and a divergence because the table is not the overlay's. An
 * overlay's **own** entities and migrations are not one, for the reason below.
 * The last two are `specs/193-admin-form-extensions/` FR-070's: `form-override`,
 * a manifest `formOverrides` entry on another module's field set, and
 * `form-override-grant`, a deployment's `formOverrideGrants` entry letting an
 * installed package override one (D-300.2). A module's slot fields are its own
 * surface and are not one. `specs/188-policy-points/` FR-016 adds two more at
 * rung 3: `policy-participant`, an overlay module's `policyContributions` entry
 * on another module's policy point, and `policy-participant-grant`, a
 * deployment's `policyParticipantGrants` entry admitting an installed package
 * to one (D-295 item 5). A module declaring its own point is not one.
 * `routes`, `ungatedRoutes`, `onBoot` and the manifest
 * declarations are deliberately absent for one uniform reason: each is a module
 * acting on its **own** surface, which is not a divergence from core. They are
 * named in {@link DivergenceBoundary.notRecorded} so a reader can tell "not a
 * divergence" from "not looked at".
 */
export type DivergenceKind =
  | 'omission'
  | 'registration'
  | 'port-provided'
  | 'port-consumed'
  | 'subscription'
  | 'interceptor'
  | 'decoration'
  | 'root-plugin'
  | 'worker'
  | 'command-hook'
  | 'command-middleware'
  | 'column-extension'
  | 'form-override'
  | 'form-override-grant'
  | 'policy-participant'
  | 'policy-participant-grant';

/**
 * `<kind>:<module>:<subject>` — the three facts that identify a divergence
 * independently of where it is written.
 *
 * **Never a file path and never a line.** A path-keyed ledger goes stale on
 * every move and a line-keyed one reds on any insertion above the site; the
 * subject is the string the platform itself uses to identify the thing — a
 * registration name, an endpoint identity, a module id. An interceptor's key
 * carries `#<phase>`, because one module may register a `pre` and a `post`
 * against one endpoint and they are two divergences with two reasons.
 */
export type DivergenceKey = string;

/** Kind-specific facts, and only the ones the derivation actually has. */
export type DivergenceDetail =
  | {
      readonly kind: 'decoration';
      /**
       * 1-based position in the wrapping chain, innermost first — and `null` in
       * the committed artefact, deliberately rather than by omission.
       *
       * **Depth is a fact about a composition, not about a tree.** A static walk
       * knows that two overlay modules decorate one name; it does not know which
       * wrapped which, because that is what `decorationOrder` and the composer's
       * emission order decide together. The runtime half of the report
       * (`contracts/divergence-report.md` §7) fills it in from
       * `ComposedModules.decorations`; recording a guess here would be the
       * report asserting something it cannot know.
       */
      readonly depth: number | null;
    }
  | {
      readonly kind: 'interceptor';
      readonly phase: 'pre' | 'post';
      readonly order: number;
      readonly id: string;
      /** Does any route registration in the composition match this identity? */
      readonly targetMatched: boolean;
    }
  | { readonly kind: 'subscription' }
  | { readonly kind: 'port-provided' }
  | { readonly kind: 'port-consumed' }
  | { readonly kind: 'registration' }
  | { readonly kind: 'worker' }
  | { readonly kind: 'root-plugin'; readonly declaredReason: string }
  | {
      readonly kind: 'command-hook';
      /** `beforeCommit` or `afterCommit`. */
      readonly phase: 'beforeCommit' | 'afterCommit';
      /** The hook's id, unique within its module. */
      readonly id: string;
      /**
       * A `fieldSlotHook`'s writers of a projected core key that the projection
       * does not hold, each with the deployment's reason, sorted by action
       * (`specs/193-admin-form-extensions/` D-300.80). Absent when there are none.
       */
      readonly unprojected?: readonly { readonly action: string; readonly reason: string }[];
    }
  | {
      readonly kind: 'command-middleware';
      /** `admit` or `observe` (`specs/189-command-middleware/` FR-034). */
      readonly phase: CommandMiddlewarePhase;
      /** The middleware's id, unique within its module. */
      readonly id: string;
      /** The action filter as the manifest wrote it. */
      readonly actions: '*' | readonly string[];
    }
  | {
      readonly kind: 'column-extension';
      /**
       * The data ladder's rung (`docs/docs/architecture/customisation-ladder.md`
       * *The data ladder*). {@link DivergenceEntry.rung} is the escalation
       * ladder's, which ranks ways of changing what core *does*; a declared
       * column is new data on a table another module owns, so its cost is on the
       * other ladder and is carried here rather than as a number that would read
       * as rung 2 (`specs/190-overlay-full-modules/` FR-047).
       */
      readonly dataRung: 'D2';
      /** The physical `x_<module>_*` columns the declaration adds, sorted. */
      readonly columns: readonly string[];
    }
  | {
      readonly kind: 'form-override';
      /**
       * The override kinds this module sets on the field, across every override
       * it declares on it, in `FIELD_OVERRIDE_KINDS` order
       * (`specs/193-admin-form-extensions/contracts/field-overrides.md` §5).
       */
      readonly kinds: readonly FieldOverrideKind[];
      /** True when every kind is presentation: no API write path changes. */
      readonly presentationOnly: boolean;
    }
  | {
      readonly kind: 'form-override-grant';
      /** The installed package name the grant matches, beside the module id (D-300.2). */
      readonly packageName: string;
    }
  | {
      readonly kind: 'policy-participant';
      /** The policy point id (`specs/188-policy-points/` FR-016). */
      readonly point: string;
      readonly combiner: PolicyCombiner;
      readonly participantId: string;
      /**
       * The chain position — `null` in the committed artefact, for the reason
       * a decoration's `depth` is: it depends on core contributors and on the
       * origin tiers, which the overlay walk does not see. The runtime plan
       * fills it in (research R-13).
       */
      readonly position: number | null;
      /** `declared` when the manifest says the participant replaces rather than refines `previous`. */
      readonly override: 'declared' | null;
    }
  | {
      readonly kind: 'policy-participant-grant';
      /** The policy point the deployment admits the package to (D-295 item 5). */
      readonly point: string;
      /** The installed package name the grant matches, beside the module id. */
      readonly packageName: string;
    }
  | { readonly kind: 'omission' };

/** One divergence: what, who wrote it, who owns it, at what cost, and why. */
export interface DivergenceEntry {
  readonly key: DivergenceKey;
  readonly kind: DivergenceKind;
  /** The overlay module that wrote it; `'core'` for an omission. */
  readonly module: string;
  /** Registration name, endpoint identity, event name, queue name, module id. */
  readonly subject: string;
  /**
   * The module that owns `subject`; `null` when a composition root registered
   * it. A name nobody registers is a **finding**, not an entry, so `null` here
   * always means "root-supplied" and never "unknown".
   */
  readonly owner: string | null;
  /**
   * Which rung of the escalation ladder this seam is
   * (`specs/107-override-report-and-ladder/contracts/escalation-ladder.md` §2),
   * or `null` for a kind that sits on no rung.
   *
   * `null` is four kinds. Three are the ones the ladder's own table marks
   * `—`: `registration` and `worker` are a module contributing its **own**
   * surface, and `omission` comes from the declaration rather than from a seam.
   * The ladder ranks ways of changing what *core* does, so a rung number on
   * those would be a cost this repository does not claim they have. The fourth,
   * `column-extension`, is new data rather than changed behaviour: its rung is
   * the data ladder's D2, carried in its detail as `dataRung`. A
   * `ModuleContext` member that the rung table classifies **not at all** is a
   * different state and is the `unclassified-seam` finding.
   */
  readonly rung: number | null;
  /** Kind-specific facts. Never free-form. */
  readonly detail: DivergenceDetail;
  /** The deployment's own sentence, from its declaration's `reasons` map. */
  readonly reason: string;
}

/**
 * What the artefact does not cover, stated rather than implied (FR-018).
 *
 * A report that lists nine seams and says nothing about the rest is
 * indistinguishable from a complete one. This is the difference between a
 * boundary statement and a silence, and it is why the two hand-written lists
 * below are hand-written: they carry a *reason* each, which no walk can produce.
 */
export interface DivergenceBoundary {
  /** Seams this artefact records. Derived — the kinds above. */
  readonly recorded: readonly DivergenceKind[];
  /** Seams that exist and are a module's own business, with why. */
  readonly notRecorded: ReadonlyArray<{ readonly seam: string; readonly why: string }>;
  /** Facts only a running process can answer, with why. */
  readonly runtimeOnly: ReadonlyArray<{ readonly fact: string; readonly why: string }>;
}

/**
 * The derived record of how one deployment's tree diverges from core (D-30).
 *
 * Committed, per deployment, in two renderings from one derivation: a `.ts` a
 * program reads and a `.md` a human reads. Deterministic — repo-relative paths,
 * sorted arrays, no timestamps — so identical inputs produce byte-identical
 * output and `overlay:check` can byte-compare both.
 *
 * The shape is published here rather than in `backend/src/overlay/` for the
 * reason {@link DeploymentDivergenceDeclarationSchema} is: it is a deployment's
 * artefact, and the runtime half of the report
 * (`specs/107-override-report-and-ladder/contracts/divergence-report.md` §7)
 * shares it. No Zod schema, deliberately: nothing parses this at a boundary —
 * it is generated by one program and byte-compared by another, both of which
 * have the type.
 */
export interface DivergenceReport {
  /** Deployment name, or `'core'` for the bare-core build. */
  readonly deployment: string;
  /**
   * The overlay root read, repo-relative; `null` for bare core.
   *
   * Still an object rather than a bare `overlayRoot`, for v2's stated reason: a
   * deployment build has one input path and recording it is what makes the
   * artefact reproducible.
   */
  readonly generatedFrom: { readonly overlayRoot: string | null };
  /**
   * Overlay-only module ids this deployment adds, sorted. (v2's `newModules`.)
   *
   * A field of its own rather than entries of kind `overlay-module`, because an
   * overlay module is the *container* of the other divergences rather than one
   * of them — and every entry names the overlay module it came from anyway.
   */
  readonly overlayModules: readonly string[];
  /** Every divergence found, sorted by key. */
  readonly entries: readonly DivergenceEntry[];
  /** What this artefact does not cover, stated rather than implied. FR-018. */
  readonly boundary: DivergenceBoundary;
}

/**
 * Refusal-token grammar for {@link ModuleErrorCodeDeclarationSchema}.
 *
 * One code, several reasons — `specs/082-error-code-ownership/contracts/error-code-ownership.md`
 * §1.4. The envelope reads `details.code` and looks up `errors.<CODE>.<token>`,
 * or `errors.<CODE>` when the raise carries no token.
 *
 * **It is a choice between two keys and not a fall-back**, which this note said
 * it was until D-190 (`specs/080-f4-real-scope/rulings.md`) measured it:
 * `localizeErrorEnvelope` composes one key, asks for it once and never re-asks.
 * So a code every raise of which carries a token has no reader for its
 * `errors.<CODE>` sentence — the operator never sees it, and deleting it is
 * still wrong, because `check:error-translations` asks its P1 question at that
 * key and at no other.
 */
export const errorCodeTokenRe = /^[a-z][a-z0-9_]*$/;

/**
 * One error code a module claims as its own
 * (`specs/090-module-owned-error-codes/contracts/error-code-declaration.md` §1.1).
 *
 * **No `message` field, and that is a decision.** The English sentence a caller
 * sees when nothing is translated is the one the raising code wrote: it already
 * exists, it is written where the condition is known, and it can interpolate.
 * A manifest message would be a third English sentence for one condition, and
 * the two would drift exactly as a permission's `label` and its
 * `adminRoles.permission.<code>` bundle key already do. The translated
 * sentences live in the declaring module's own `i18n/<language>.json` under
 * `errors.<CODE>`, which is where the envelope already looks.
 *
 * **`tokens` is declared rather than inferred** because a static reader that
 * does not know the token set cannot tell `errors.CART_COUPON_REJECTED.expired`
 * from a key whose tail is not a code at all — which is a finding. Fourteen keys
 * in `invoices` and `carts` have this shape today.
 *
 * A code raised with a `details.code` the static read cannot spell — a
 * variable, a details object handed down, a spread — **must** declare its
 * `tokens` (issue #83). **`tokens: []` is a declaration**, not an absence: it
 * states that such a raise's `details` never carries a `code`.
 */
export const ModuleErrorCodeDeclarationSchema = z.object({
  code: z.string().regex(errorCodeRe),
  tokens: z.array(z.string().regex(errorCodeTokenRe)).optional(),
});
export type ModuleErrorCodeDeclaration = z.infer<typeof ModuleErrorCodeDeclarationSchema>;

/**
 * One capability this module **owns** and declares mutually exclusive
 * (`specs/132-connector-family-discovery/contracts/module-capabilities.md` R3.1).
 *
 * The owner declares exclusivity, never the member, and three things follow that
 * are otherwise loose ends. The refusal code stays on the semantic owner, which
 * is what D-95.2 requires — a member raises it and must **not** declare it. A
 * member cannot make a capability exclusive by accident, and cannot un-make it.
 * And if the owner module is not installed in a deployment, the capability is
 * simply not exclusive there, which is the honest answer rather than a refusal:
 * without the shared layer there is no lock row and nothing to enforce with
 * (R3.5).
 */
export const ExclusiveCapabilitySchema = z.object({
  /** The capability this module owns and declares mutually exclusive. */
  key: z.string().regex(capabilityKeyRe),
  /** The code raised when a second member is activated. Owned by this module. */
  errorCode: z.string().regex(errorCodeRe),
});
export type ExclusiveCapability = z.infer<typeof ExclusiveCapabilitySchema>;

/**
 * The shape of an **organization permission** code (`specs/170-organization-roles/`,
 * FR-020, research R-2): `<module>.<action>`, lower snake case, exactly one dot.
 *
 * The operator vocabulary is `<area>:<action>` (`permissions` below). Two
 * shapes make a mix-up visible in review, and the permission inventory's
 * `cross-vocabulary` finding makes it fail the build.
 */
export const ORGANIZATION_PERMISSION_CODE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

/**
 * One organization permission a module declares — a buyer action its routes
 * or services gate (`contracts/organization-permissions-manifest.md` §1).
 *
 * `label` and `description` are the English fallbacks; the translations live
 * in the declaring module's own bundle under
 * `organizationPermissions.<code>.label` and `.description`. `memberDefault`
 * says whether an Organization's *Member* role holds the code from the moment
 * it is first offered (FR-021, research R-17).
 */
export const moduleOrganizationPermissionDeclarationSchema = z
  .object({
    code: z.string().regex(ORGANIZATION_PERMISSION_CODE),
    label: z.string().min(1).max(160),
    description: z.string().min(1).max(500),
    memberDefault: z.boolean(),
  })
  .strict();
export type ModuleOrganizationPermissionDeclaration = z.infer<
  typeof moduleOrganizationPermissionDeclarationSchema
>;

// ---------------------------------------------------------------------------
// Entity extensions — side tables on extensible hosts
// (`specs/187-side-table-extensions/`, D-294; data ladder D1)
// ---------------------------------------------------------------------------

/**
 * One side table this module owns on an extensible host
 * (`specs/187-side-table-extensions/contracts/entity-extension-declaration.md`
 * §1, FR-001).
 *
 * It carries no columns: the table, its entity and its migration are the
 * declaring module's own. What the declaration adds is the claim the platform
 * verifies — at `migrate` and at boot — that the table's single-column primary
 * key is a cascading foreign key to the host's primary key, and that its
 * tenancy follows its host's.
 */
export const EntityExtensionDeclarationSchema = z
  .object({
    /** `<ownerModuleId>.<EntityClassName>` of an extensible host, e.g. `organizations.Organization`. */
    entity: z.string().regex(/^_?[a-z][a-z0-9_]*\.[A-Z][A-Za-z0-9]*$/),
    /** The declaring module's own table: lower-case identifier, ≤ 63 bytes. */
    table: z.string().regex(/^[a-z][a-z0-9_]*$/).max(63),
  })
  .strict();
export type EntityExtensionDeclaration = z.infer<typeof EntityExtensionDeclarationSchema>;

/** At most this many side tables per module (FR-001). */
export const MAX_ENTITY_EXTENSIONS_PER_MODULE = 16;

/**
 * E5 (`duplicate-table`) — the one entity-extension rule one manifest can
 * decide alone. E2 – E4 need every composed manifest (which hosts exist, who
 * owns them, the dependency closure), so they are the platform's
 * (`@endora-commerce/platform`, `resolveEntityExtensions`).
 */
function assertEntityExtensionRules(m: ModuleManifest): void {
  const seen = new Set<string>();
  for (const declaration of m.extends ?? []) {
    if (seen.has(declaration.table)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares side table "${declaration.table}" twice ` +
          '(duplicate-table). A table extends one host; list it once.',
      );
    }
    seen.add(declaration.table);
  }
}

/**
 * Where the platform found a composed module — its **trust tier**
 * (`specs/189-command-middleware/contracts/module-origin.md` §1, ruling D-296.10;
 * that contract is the single statement of this type).
 *
 * - `core`: a workspace module of this repository, composed through the
 *   generated composer; or, in an instance, an installed package that is one of
 *   this release's first-party module packages.
 * - `deployment`: a per-deployment overlay module.
 * - `package`: every other installed package.
 *
 * **Derived, never declared.** The loader that found the module stamps it on the
 * composed entry; a manifest cannot carry it ({@link defineModuleManifest}
 * refuses an `origin` key), and a per-point grant in a deployment's divergence
 * declaration never changes it (§5). It is not the platform's discovery type
 * `ModuleIdClaimOrigin` (`core` / `overlay` / `package`), which answers a
 * different question (§6). A consumer that shows a tier uses these three words.
 */
export const MODULE_ORIGINS = ['core', 'deployment', 'package'] as const;
export type ModuleOrigin = (typeof MODULE_ORIGINS)[number];

/**
 * The guard seams: the four registrations a composition root supplies through which Principles XI
 * and XIII are enforced (`specs/189-command-middleware/contracts/guard-seam-narrowing.md` §1, owner
 * ruling D-296.5 as amended).
 *
 * **A list, not a derivation**, because no ledger fact tells a guard seam from other root plumbing
 * (`redis`, `orm`, `requireAdmin`, …). D-296 narrows D-156.4 for these four names only: an overlay
 * module's decoration of one is deprecated in 0.113.0 and refused from 0.114.0, while every other
 * root-supplied registration stays decoratable by an overlay. Changing the list is a ruling that
 * amends D-296, and `modules.test.ts` pins it.
 */
export const GUARD_SEAM_REGISTRATIONS = ['commandBus', 'auditLogService', 'eventBus', 'emFactory'] as const;
export type GuardSeamRegistration = (typeof GUARD_SEAM_REGISTRATIONS)[number];

export const isGuardSeamRegistration = (name: string): name is GuardSeamRegistration =>
  (GUARD_SEAM_REGISTRATIONS as readonly string[]).includes(name);

const GUARD_SEAM_REPLACEMENTS: Readonly<Record<GuardSeamRegistration, string>> = {
  commandBus:
    'command middleware: `admit` to refuse, `observe` to measure; a command hook for one declared action',
  auditLogService:
    '`observe` middleware for an extra sink, or a read of `audit_log_entries` for a durable one; the audit writer itself is not replaceable',
  eventBus: '`ctx.subscribe` for a reaction; an `afterCommit` hook for durable delivery',
  emFactory: 'none. Tenant scoping is not overridable (Principle XI). Ask the owning module for a port',
};

/**
 * What to use instead of decorating a guard seam (`guard-seam-narrowing.md` §2). The one statement
 * of the replacement table: the platform's warning and the CLI's `deprecated-decoration` finding
 * both read it from here, because the CLI reads an instance without loading the platform.
 */
export function guardSeamReplacementFor(name: GuardSeamRegistration): string {
  return GUARD_SEAM_REPLACEMENTS[name];
}

/** What an erasure pass of another module may call on one port (`erasurePorts.grants`, issue #3915). */
export const erasurePortGrantSchema = z
  .object({
    /** Methods that write nothing. */
    reads: z.array(z.string().min(1)).min(1).readonly().optional(),
    /** Methods that erase this module's own data of an anonymised account. */
    erases: z.array(z.string().min(1)).min(1).readonly().optional(),
  })
  .strict()
  .superRefine(({ reads = [], erases = [] }, ctx) => {
    if (reads.length + erases.length === 0) ctx.addIssue({ code: 'custom', message: 'a grant names at least one method' });
    for (const method of reads) {
      if (erases.includes(method)) ctx.addIssue({ code: 'custom', message: `'${method}' is listed in both \`reads\` and \`erases\`` });
    }
  });
export type ErasurePortGrant = z.infer<typeof erasurePortGrantSchema>;

export const ModuleManifestSchema = z.object({
  id: z.string().regex(moduleIdRe),
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  version: z.string().regex(moduleVersionRe),
  dependencies: z.array(z.string().regex(moduleIdRe)).default([]),
  /**
   * Real port edges withheld from `dependencies` for install-ordering reasons
   * (feature 073, Amendment A1). Consumed by `check-port-dependencies.ts` and
   * by the lifecycle's flip-time dependency refusals; never by the install
   * order or the migration order.
   */
  acknowledgedDependencies: z.array(ModuleAcknowledgedDependencySchema).optional(),
  /**
   * Real container edges that deliberately do **not** bind the operator (D-44).
   * Consumed by `check-port-dependencies.ts` for the ownership claim; read by
   * no graph and by no ordering. See {@link ModuleNonBindingDependencySchema}.
   */
  nonBindingDependencies: z.array(ModuleNonBindingDependencySchema).optional(),
  /**
   * Operator-activation control (feature 073). Optional only while the
   * conversion sweep is in flight: `check-module-gating` requires it as soon
   * as a module's seams are converted, so a converted module without it fails
   * CI rather than resolving to an implicit "on".
   */
  activation: ModuleActivationSchema.optional(),
  /**
   * Per-module settings declaration consumed by the existing feature 004
   * `ManifestReconciler`. When present, its `moduleCode` MUST equal the
   * outer `id` — the loader enforces this at boot.
   */
  settings: ModuleSettingsManifestSchema.optional(),
  /**
   * Per-module Admin UI translation declaration (feature 019).
   * When present, the lifecycle install hook ingests bundle JSON files
   * from `<bundlesDir>` into the platform's `translation_bundles` store.
   */
  i18n: ModuleI18nManifestSchema.optional(),
  /**
   * Per-module documentation declaration (feature 100 / roadmap F12).
   *
   * `{ dir }` — the module ships its pages at that directory under its own
   * root; `false` — it ships none, deliberately; **absent** — nobody has
   * decided, which is where every module stands in Phase 1 while the pages are
   * still in the site's own tree. See {@link ModuleDocsDeclarationSchema} for
   * why the last two are not one state.
   */
  docs: ModuleDocsDeclarationSchema.optional(),
  /**
   * Per-module demo data declaration (feature 113, D-209).
   *
   * `{ summary, seed, reset, after? }` — the module ships demo rows for its own
   * tables; `false` — it has nothing to demonstrate, deliberately; **absent** —
   * nobody has decided. See {@link ModuleDemoDeclarationSchema} for why the last
   * two are not one state, and {@link ModuleDemoManifest} for what a body may
   * do.
   *
   * Declaring it creates **no** lifecycle edge: it puts no module in
   * `dependencies`, changes no migration order and does not stand in the way of
   * an operator switching another module off (§2.3, FR-005).
   */
  demo: ModuleDemoDeclarationSchema.optional(),
  /**
   * Per-module Admin Command Palette action declarations (feature 020).
   * Each entry becomes a row in `module_actions` at install time and is
   * surfaced in the admin's command palette under the Actions group.
   * Within-module id uniqueness is enforced by the schema.
   */
  actions: ModuleActionsManifestSchema.optional(),
  /**
   * Per-module admin permission codes merged into the assignable catalogue
   * when the module is enabled (feature 026).
   */
  permissions: z.array(modulePermissionDeclarationSchema).optional(),
  /**
   * The **organization** permissions this module declares — the buyer actions
   * its routes and services gate (`specs/170-organization-roles/`, FR-020). A
   * different vocabulary from `permissions` above, which is the operator's;
   * the two never meet. Each code sits in this module's own namespace
   * (`<id>.<action>`), which {@link defineModuleManifest} enforces.
   *
   * Absent means "this module gates no buyer action", which is true of most
   * modules and is not a finding.
   */
  organizationPermissions: z.array(moduleOrganizationPermissionDeclarationSchema).optional(),
  /**
   * Per-module transactional email declarations (feature 047). Each entry is
   * reconciled into `transactional_emails` at boot; default subject/content are
   * supplied separately at runtime via the EmailDefaultsRegistry.
   */
  transactionalEmails: z.array(transactionalEmailManifestEntrySchema).optional(),
  /**
   * The capability families this module declares itself a **member** of
   * (feature 132, `contracts/module-capabilities.md` R1).
   *
   * A key is a kebab-case string, not an enum: `CAPABILITY_KEYS` spells the
   * three this repository mints, and a capability owned by a package this
   * repository does not contain is spelled by its owner and needs no entry
   * anywhere here. That openness is the point — it is what lets a connector
   * installed from npm and a per-deployment overlay module join a family on the
   * same terms as a core module, which the three arrays below cannot (R2.1).
   *
   * It carries **membership only** (R1.4). The activation setting code is
   * `activation.settingCode`, which every member already declares and which the
   * registry cache already indexes by module; the three arrays this field
   * replaces each carried a second field byte-identical to it in every entry
   * that could be checked, which is D-100 written into a schema.
   *
   * Declaring it creates **no** lifecycle edge (R1.5): no `dependencies` entry,
   * no migration ordering, no install ordering, and no obstacle to an operator
   * switching the capability's owner off. The same sentence `demo` carries, and
   * enforced the same way — no graph reads this field.
   *
   * Absent means "this module declares no capability", which is true of most
   * modules and is not a finding.
   */
  capabilities: z.array(z.string().regex(capabilityKeyRe)).optional(),
  /**
   * The capabilities this module **owns** and declares mutually exclusive
   * (feature 132, R3.1). See {@link ExclusiveCapabilitySchema}.
   */
  exclusiveCapabilities: z.array(ExclusiveCapabilitySchema).optional(),
  // Feature 132 — `pimConnector`, `invoiceLedger` and `erpConnector` are **gone**.
  //
  // Three `z.literal(true).optional()` flags, one per family, each declared by one or
  // two modules and each read by **nothing**: every exclusion answered from a
  // hand-written array in this package instead. The doc comment on `invoiceLedger`
  // asked for this removal by name, and put the question it could not answer alone —
  // *"is the flag the source, or the table?"* The answer is neither: the manifest is
  // the source, in one field for all families (`capabilities` above), and both the
  // flags and the tables go.
  //
  // This is a **breaking** manifest-schema change for any consumer that declared one,
  // which is three modules in this tree and potentially a package outside it; the
  // replacement is one line and is additive.
  /**
   * The operator-visible error codes this module owns (feature 090, D-182).
   *
   * The declaration is what routes the code's sentence to this module's bundle:
   * `errors.<CODE>` in `<module>/i18n/<language>.json`. Which module owns a code
   * is `specs/082-error-code-ownership/contracts/error-code-ownership.md` §1 —
   * the domain noun decides, never the thrower, so `orders` raising `CART_EMPTY`
   * leaves the code owned by `carts`.
   *
   * Absent means "this module owns no operator-visible error code", which is
   * true of most modules and is not a finding.
   */
  errorCodes: z.array(ModuleErrorCodeDeclarationSchema).optional(),
  /**
   * The Page Builder blocks this module owns (feature 096, FR-001/FR-006).
   *
   * A block's `name` is `<this module's id>.<LocalName>` and is **persisted**:
   * it is written into the `type` position of a Puck node in a `jsonb` column
   * and is the only link between a stored node and the module that can render
   * it. Which module owns a block is the domain noun its fields and data belong
   * to — the rule `specs/082-error-code-ownership/contracts/error-code-ownership.md`
   * §1 already applies to error codes — never the package the renderer file
   * currently sits in.
   *
   * Absent means "this module owns no Page Builder block", which is true of
   * most modules and is not a finding.
   */
  blocks: z.array(BlockDefinitionSchema).optional(),
  /**
   * The palette sections this module declares (feature 096, FR-009).
   *
   * Declared rather than hard-coded so that contributing a block into a section
   * costs no edit to a shared `categories` map in a package the contributor
   * does not own. Two modules declaring the same key for the same context is
   * expected and merges; a category exists per context, so `layout` for `cms`
   * and `layout` for `email` are two entries.
   */
  blockCategories: z.array(BlockCategorySchema).optional(),
  /**
   * The environment inputs this module owns (`specs/117-instance-bring-up/`
   * FR-002; `contracts/environment-inputs.md` §R2.2).
   *
   * **This is the only way a module's requirements can reach a client.** A
   * module package ships `dist`, `i18n` and `docs`; `.env.example` is a file in
   * *this* repository. So a client who scaffolds an instance, installs thirty
   * modules and copies the example gets a file that does not mention the
   * variables those modules read — and meets each one as a boot that failed for
   * a reason nothing named. Declared here, the same tree walk that picks up
   * `permissions`, `actions` and `errorCodes` carries them into the generated
   * manifest index, so a core module, a per-deployment overlay module and an
   * installed package all declare on identical terms.
   *
   * **A module declares only what it *owns*.** Most of what a module reads is
   * not its own: `NODE_ENV`, `BACKEND_ROLE`, `STOREFRONT_BASE_URL`,
   * `REVALIDATE_SECRET` and `SETTINGS_SECRET_ENCRYPTION_KEY` are the platform's,
   * declared once in `packages/platform/src/env/index.ts`, and a module's read
   * of one is satisfied by that declaration. Declaring them again would be one
   * fact with thirty homes and thirty `describes` (D-100), so
   * {@link defineModuleManifest} refuses an entry whose `owner` is not this
   * module — and `check:env-inputs` refuses one whose name the platform already
   * owns.
   *
   * Absent means "this module reads no environment variable of its own", which
   * is true of most modules and is not a finding.
   */
  env: z.array(EnvironmentInputSchema).optional(),
  /**
   * The Command actions this module opens to command hooks, and for which
   * phases (`specs/176-command-hooks-outbox/` FR-010,
   * `contracts/command-hooks-api.md` §1).
   *
   * Each entry is derived from a typed ref the module publishes in
   * `@endora-commerce/contracts` (`toHookableActionDeclaration(ref)`), so the
   * manifest and every hook author name one constant. The declaration is a
   * public contract: a composition refuses a hook on an action no composed
   * module declares, or for a phase this list does not offer. Declare only a
   * Command whose `run` is complete and that is not reversible.
   *
   * {@link defineModuleManifest} refuses one action listed twice; two modules
   * declaring one action is the composer's refusal, because it needs both.
   *
   * Absent means "nothing in this module is hookable", which is true of most
   * modules and is not a finding.
   */
  hookableActions: z.array(HookableActionDeclarationSchema).optional(),
  /**
   * The actions this module may run as a buyer's own storefront write
   * (`specs/193-admin-form-extensions/` D-300.10, issue #2027): a Command of
   * one of them may claim `buyerSelfService`, which the platform's field-rule
   * check skips under a `system` or `customer` actor with no acting admin, and
   * every child Command it runs inherits. The Command Bus refuses the claim on
   * any action no composed module lists here, so a worker, an import or a
   * callback cannot opt out of field rules by setting it. The claim is the
   * grant the kernel mints per listed action for this module only, from
   * `ctx.buyerSelfServiceGrant(action)` (`specs/189-command-middleware/`
   * D-296.14): another module cannot claim this module's action.
   *
   * {@link defineModuleManifest} refuses one action listed twice; two modules
   * listing one action is the composer's refusal. Absent means none.
   */
  buyerSelfServiceActions: z.array(z.string().regex(hookableActionRe)).readonly().optional(),
  /**
   * The **owner** actions this module may claim as a buyer's own write through
   * the owner's port (`specs/189-command-middleware/` D-296.15, issue #2207):
   * `customers` lists `customer_account.register_standalone`, which it asks of
   * `customerAccountCommandPort.createStandalone` for the storefront
   * registration. Each entry earns this module one caller-held
   * `BuyerSelfServiceCallGrant`, from `ctx.buyerSelfServiceCallGrant(action)`,
   * which the owner's port checks before it puts its own grant on the
   * Command; a port that offers the option refuses anything else.
   *
   * The composer seals the list before the first module registers and refuses
   * an action no composed manifest lists in `buyerSelfServiceActions`, one this
   * module owns itself, and one whose owner is not among this module's
   * `dependencies`, `acknowledgedDependencies` or `refuses-without` edges.
   * {@link defineModuleManifest} refuses one action listed twice. Absent means
   * none.
   */
  buyerSelfServiceCalls: z.array(z.string().regex(hookableActionRe)).readonly().optional(),
  /**
   * The audit object types whose entries keep the request's IP address and
   * user agent when written in a request that identifies nobody — no session —
   * or outside any request (issue #2574, `specs/conventions/audit-state.md`
   * §7). Every other such entry leaves both columns empty. `admin_users` lists
   * `admin_user`: an administrator's own anonymous paths, a sign-in among
   * them, are a platform-global principal's.
   *
   * Read by the Command Bus from the composed manifests; absent means none.
   * Never list a customer account, an Organization or a tenant-scoped record.
   */
  keepNetworkDetailsObjectTypes: z.array(z.string().min(1)).readonly().optional(),
  /**
   * This module's rule-check-only actions (`specs/193-admin-form-extensions/`
   * `contracts/field-rules.md` §2, issue #2030): Commands it runs that are
   * never hookable and that a field set may list as a `ruleCheckOnly` writer.
   * A listed action belongs to this module, whatever its namespace; an action
   * no manifest lists belongs to the module that declares hookable actions in
   * its namespace (the segment before the first dot).
   *
   * {@link defineModuleManifest} refuses one action listed twice, or listed
   * here and in this manifest's `hookableActions`; two modules listing one
   * action, or one module listing another's hookable action, is the form
   * registry's refusal. Absent means none.
   */
  ruleCheckActions: z.array(z.string().regex(hookableActionRe)).readonly().optional(),
  /**
   * This module's erasure Commands that no field set of its own carries
   * (`specs/189-command-middleware/` D-296.13, FR-066, issue #2189): each runs
   * a personal-data erasure on the Command Bus — typically from an event and a
   * reconciliation, with no form behind it. A listed action is this module's,
   * whatever its namespace, as in `ruleCheckActions`. The composition adds it
   * to the declared erasures beside a field set's `erasures`: the kernel mints
   * its erasure grant (`ctx.erasureGrant(action)`, D-296.12), and only an
   * `admit` that names it exactly may refuse it (D-296.11).
   *
   * {@link defineModuleManifest} refuses one action listed twice, or listed
   * here and in this manifest's `ruleCheckActions`; two modules listing one
   * action, an action of another module, a rule-check action, and an action a
   * field set also declares an erasure are the form registry's refusals.
   * Absent means none.
   */
  erasureActions: z.array(z.string().regex(hookableActionRe)).readonly().optional(),
  /**
   * The ports of an erasure pass (issue #3915), marked on both sides. `uses`:
   * ports of other modules this module's own passes may name. `grants`: the
   * methods of its ports this module opens to the passes of others, also while it
   * is off, and what each is. During a method under `reads` nobody writes: every
   * write is refused. One under `erases` changes nothing but this module's data,
   * sends nothing and checks for itself that the account is anonymised. A method
   * in neither list is refused. A pass naming a port without both marks, and a
   * grant of a port the module does not publish, are refused at composition.
   * Absent means none.
   */
  erasurePorts: z
    .object({
      uses: z.array(z.string().min(1)).readonly().optional(),
      grants: z.record(z.string().min(1), erasurePortGrantSchema).optional(),
    })
    .strict()
    .optional(),
  /**
   * The record merge (`specs/192-organization-merge/`,
   * `contracts/merge-mechanism.md` §1): `hosts` — the record types this module
   * owns and lets the platform merge; `participates` — every reference this
   * module's persisted rows hold to a host's records, with its disposition and
   * phase. Each participation that moves anything is registered at composition
   * with `ctx.merge.participate(host, key, participant)`, and the host with
   * `ctx.merge.host(type, impl)`; a declaration without its registration (or
   * the reverse) refuses the boot.
   *
   * `check:merge-participation` holds every persisted `organizationId` /
   * `*OrganizationId(s)` / `projectId` / `*ProjectId` property to exactly one
   * declaration of its own module (FR-045), and the platform refuses a merge
   * start while a present module holds an undeclared one (R-9).
   *
   * Absent means "this module neither hosts nor references a mergeable
   * record", which is true of most modules and is not a finding.
   */
  merge: moduleMergeDeclarationSchema.optional(),
  // `specs/187-side-table-extensions/` — kept last, in its own block.
  /**
   * Side tables this module owns on extensible hosts (data ladder D1,
   * `specs/187-side-table-extensions/` FR-001). Declaring creates no lifecycle
   * edge of its own: the host's owner must already be in `dependencies`
   * (FR-004), which is what orders the migrations.
   *
   * Absent means "this module extends no host", which is true of most modules
   * and is not a finding.
   */
  extends: z.array(EntityExtensionDeclarationSchema).max(MAX_ENTITY_EXTENSIONS_PER_MODULE).optional(),
  /**
   * The command middleware this module contributes to the Command Bus
   * (`specs/189-command-middleware/` FR-001, `contracts/command-middleware-api.md`
   * §1): code that runs for **every** Command whose action matches the filter,
   * children included — `admit` before the Command does anything, `observe`
   * after its run committed or rolled back.
   *
   * The code is registered through `ctx.commandMiddleware` with the same id and
   * phase; composition refuses a declaration without a registration and the
   * reverse. Which phases a module may contribute is decided at composition
   * from its **derived** origin, never from here: an installed third-party
   * package may contribute `observe` only (D-296.3).
   *
   * {@link defineModuleManifest} refuses one id declared twice, a `timeoutMs`
   * above its phase's maximum, and a filter list with a duplicate or a covered
   * entry. Absent means "this module contributes no middleware", which is true
   * of most modules and is not a finding.
   */
  commandMiddleware: z.array(CommandMiddlewareDeclarationSchema).optional(),
  // `specs/193-admin-form-extensions/` — kept last, in its own block.
  /**
   * The field sets this module owns, one per host entity
   * (`contracts/form-field-declaration.md` §2, FR-001): the constants its
   * contracts file declares with `defineFieldSet`. `ownerModuleId` must equal
   * this manifest's id.
   */
  fieldSets: z.array(FieldSetDeclarationSchema).readonly().optional(),
  /**
   * The admin forms this module's screens render, each over a field set
   * (`defineAdminForm`). The field set may be another module's — the module
   * whose screen renders the form declares it, and depends on the set's owner
   * (FR-083).
   */
  adminForms: z.array(AdminFormDeclarationSchema).readonly().optional(),
  /**
   * Overrides of fields of another module's field set (`contracts/field-overrides.md`
   * §1, FR-020): honoured from origin `deployment`, and from `package` only
   * under a `formOverrideGrants` entry (FR-051); at most 200.
   */
  formOverrides: z.array(FieldOverrideSchema).max(MAX_FORM_OVERRIDES_PER_MODULE).readonly().optional(),
  /**
   * The input controls this module's admin layer supplies (`contracts/input-controls.md`
   * §1, FR-031), each `<moduleId>.<name>`; the components are its admin `controls`.
   */
  inputControls: z.array(InputControlDeclarationSchema).readonly().optional(),
  // `specs/188-policy-points/` — kept last, in its own block.
  /**
   * The policy points this module owns (`specs/188-policy-points/` FR-001,
   * FR-002): decisions other modules may take part in. Each entry is derived
   * from the ref the module publishes (`toPolicyPointDeclaration(ref)`), and
   * the code binds its default with `ctx.policyPoint(ref, …)`.
   *
   * {@link defineModuleManifest} refuses an id not prefixed by this manifest's
   * id and one id listed twice; two modules declaring one id is the
   * composer's refusal. Absent means "this module owns no policy point".
   */
  policyPoints: z.array(PolicyPointDeclarationSchema).optional(),
  /**
   * The participants this module contributes to other modules' policy points
   * (FR-003, research R-2): the code registers each with
   * `ctx.policyParticipants` under the same id, and composition refuses either
   * without the other. A non-binding edge: it orders nothing, binds no
   * operator, and is dropped when the point's owner is not composed (FR-004).
   * It coexists with `dependencies` on the owner and is not a
   * `nonBindingDependencies` entry.
   *
   * {@link defineModuleManifest} refuses a duplicate `(point, id)` and a
   * contribution to this module's own point. Absent means none.
   */
  policyContributions: z.array(PolicyContributionDeclarationSchema).optional(),
});
export type ModuleManifest = z.infer<typeof ModuleManifestSchema>;

/**
 * `specs/188-policy-points/` FR-002, FR-003 — what one manifest can decide
 * about its policy declarations on its own. A point id is owned by the module
 * that prefixes it; a module's own participant is its default, declared in
 * `policyPoints`, never contributed.
 */
function assertPolicyPointRules(m: ModuleManifest): void {
  const points = new Set<string>();
  for (const point of m.policyPoints ?? []) {
    const owner = point.id.slice(0, point.id.indexOf('.'));
    if (owner !== m.id) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares policy point "${point.id}", whose owner prefix is ` +
          `"${owner}". A module declares only its own points, as \`${m.id}.<camelName>\`.`,
      );
    }
    if (points.has(point.id)) {
      throw new Error(`[contracts/modules] manifest "${m.id}" declares policy point "${point.id}" twice.`);
    }
    points.add(point.id);
  }
  const participations = new Set<string>();
  for (const contribution of m.policyContributions ?? []) {
    const key = `${contribution.point}#${contribution.id}`;
    if (contribution.point.slice(0, contribution.point.indexOf('.')) === m.id) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" contributes "${key}" to its own point. An owner's ` +
          'participant is its default, bound with `ctx.policyPoint`; drop the contribution.',
      );
    }
    if (participations.has(key)) {
      throw new Error(`[contracts/modules] manifest "${m.id}" contributes "${key}" twice.`);
    }
    participations.add(key);
  }
}

/**
 * The cross-field activation rules (feature 073,
 * `contracts/module-activation-manifest.md`). They live here rather than in
 * the schema because a Zod union of two non-strict objects accepts a value
 * carrying both forms, and because the resulting message has to name the
 * module the author is looking at.
 */
function assertActivationRules(id: string, activation: unknown): void {
  const block = activation as Record<string, unknown>;
  const declaresControl =
    typeof block['settingCode'] === 'string' && typeof block['default'] === 'boolean';
  const declaresNonDeactivatable =
    block['nonDeactivatable'] === true &&
    typeof block['reason'] === 'string' &&
    block['reason'].length > 0;

  // 1. Exactly one form.
  if (declaresControl === declaresNonDeactivatable) {
    throw new Error(
      `[contracts/modules] manifest "${id}" must declare exactly one activation ` +
        `form: either { settingCode, default } or { nonDeactivatable: true, reason }.`,
    );
  }

  // 2. An `_`-prefixed id is platform-internal by convention (`moduleIdRe`);
  //    this makes the convention enforceable.
  if (id.startsWith('_') && !declaresNonDeactivatable) {
    throw new Error(
      `[contracts/modules] manifest "${id}" is platform-internal (leading "_") ` +
        `and MUST declare activation as { nonDeactivatable: true, reason }.`,
    );
  }

  // 3. The control belongs to the declaring module. Adopting an existing
  //    ad-hoc control (FR-014) is allowed precisely because every such code
  //    — `blog.enabled`, `prompt_actions.enabled`, `ksef.integration.enabled` —
  //    already sits under its own module's namespace.
  if (declaresControl) {
    const code = block['settingCode'] as string;
    if (code !== id && !code.startsWith(`${id}.`)) {
      throw new Error(
        `[contracts/modules] manifest "${id}" declares activation setting ` +
          `"${code}", which is outside the module's own namespace ` +
          `("${id}" or "${id}.*").`,
      );
    }
  }

  // 4. Only a module that can be switched off can keep data while it is off;
  //    on the locked form the declaration would be stripped without a word.
  if (declaresNonDeactivatable && 'keepsPersonalDataWhileOff' in block) {
    throw new Error(
      `[contracts/modules] manifest "${id}" declares keepsPersonalDataWhileOff on a ` +
        `non-deactivatable activation; a module that is never off cannot keep data while off.`,
    );
  }
}

/**
 * The four cross-field capability rules (feature 132,
 * `contracts/module-capabilities.md` R4).
 *
 * They sit beside the activation rules for the reason `assertActivationRules`
 * states about itself: they are cross-field, a non-strict object schema accepts
 * a value carrying both arms, and the message has to name the module the author
 * is looking at — and the key, since a manifest may declare several.
 *
 * **Two rules are deliberately not here**, and both for the same reason:
 * this function sees **one** manifest and cannot see a family. "Exactly one
 * installed module may own a key" (R3.4) and "a member of an *exclusive* key may
 * not declare `activation.default: true`" (R3.6) are refused at derivation, in
 * `capabilityRegistryFrom`, where both facts are in hand.
 */
function assertCapabilityRules(m: ModuleManifest): void {
  const memberships = m.capabilities ?? [];
  const owned = m.exclusiveCapabilities ?? [];

  // R4.1 — a member with no activation control cannot participate in an
  // exclusion that is resolved on the activation axis, so the declaration would
  // be a claim nothing could ever check. Asked of members only: an owner is not
  // resolved on that axis, its members are.
  if (memberships.length > 0 && m.activation === undefined) {
    throw new Error(
      `[contracts/modules] manifest "${m.id}" declares capability membership ` +
        `(${memberships.join(', ')}) but no \`activation\` block. A member with no ` +
        `activation control cannot participate in an exclusion that is resolved on ` +
        `the activation axis, so the membership could never be enforced or released.`,
    );
  }

  // R4.2 — a duplicate says nothing the single entry does not, and a family read
  // that counts entries rather than modules would count this member twice.
  const seenMembership = new Set<string>();
  for (const key of memberships) {
    if (seenMembership.has(key)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares capability "${key}" twice ` +
          `in \`capabilities\`. Membership is a set; drop the duplicate.`,
      );
    }
    seenMembership.add(key);
  }

  // R4.3 — two entries for one key are two refusal codes for one condition, and
  // nothing decides which of them an operator meets.
  const seenOwned = new Set<string>();
  for (const entry of owned) {
    if (seenOwned.has(entry.key)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares capability "${entry.key}" ` +
          `twice in \`exclusiveCapabilities\`. A key has one owner and one refusal ` +
          `code; two entries leave nothing to decide which an operator meets.`,
      );
    }
    seenOwned.add(entry.key);
  }

  // R4.4 / R3.3 — an owner that is also a member would exclude itself from its
  // own family. Two *different* keys in the two arrays are fine and expected:
  // keys never exclude each other (`capability-exclusivity.md` R2.5).
  for (const key of seenOwned) {
    if (seenMembership.has(key)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares capability "${key}" as both ` +
          `a membership and an exclusive capability it owns. An owner that is also a ` +
          `member would exclude itself from its own family.`,
      );
    }
  }
}

/**
 * The three `nonBindingDependencies` rules (D-44 §5).
 *
 * They sit beside the activation rules for the same reason: two of the three
 * are cross-field — one reads `dependencies` and `acknowledgedDependencies`,
 * one reads `kind` against `whenAbsent` — and the message has to name the
 * module the author is looking at.
 */
function assertNonBindingRules(m: ModuleManifest): void {
  const acknowledged = new Set(
    (m.acknowledgedDependencies ?? []).map((edge) => edge.moduleId),
  );
  for (const edge of m.nonBindingDependencies ?? []) {
    // 1. No self-edges. The array's element regex applies per element and
    //    cannot see the outer id, exactly as with `dependencies`.
    if (edge.moduleId === m.id) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares a non-binding dependency on ` +
          `itself (forbidden).`,
      );
    }
    // 2. One edge, one claim, in one place — the mirror of the
    //    `acknowledgedDependencies` rule above. A target declared in either of
    //    the other two arrays already carries the bind, so a withdrawal beside
    //    it is a second record of the same edge that nothing keeps in step.
    if (m.dependencies.includes(edge.moduleId)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares a non-binding dependency on ` +
          `"${edge.moduleId}", which it already declares in \`dependencies\` — that ` +
          `declaration already binds the operator, so drop one of the two.`,
      );
    }
    if (acknowledged.has(edge.moduleId)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares a non-binding dependency on ` +
          `"${edge.moduleId}", which it already acknowledges — an acknowledged edge is ` +
          `read by the refusal graph, so the two claims contradict each other.`,
      );
    }
    // 3. `whenAbsent` is the `degrades-without` kind's entire content: the
    //    behaviour the module promises and the sentence the platform screen
    //    renders. A `contributes-to` edge has no degradation to describe.
    if (edge.kind === 'degrades-without' && edge.whenAbsent === undefined) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares "${edge.moduleId}:${edge.name}" ` +
          `as \`degrades-without\` with no \`whenAbsent\` — the kind is a promise about ` +
          `behaviour and the sentence is what a reviewer and an off-state test hold it to.`,
      );
    }
    // 3a. And it is the whole of `refuses-without`, for a sharper reason: the
    //     outcome that kind produces is the one an undeclared gated port
    //     produces anyway, so the sentence is the only thing the declaration
    //     adds. Without it the entry classifies identically to no entry at
    //     all, and the operator's dialog falls back to a translated default
    //     that names no capability.
    if (edge.kind === 'refuses-without' && edge.whenAbsent === undefined) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares "${edge.moduleId}:${edge.name}" ` +
          `as \`refuses-without\` with no \`whenAbsent\` — the ledger classifies such an ` +
          `edge exactly as it classifies an undeclared one, so the sentence is the whole ` +
          `of what the declaration buys. Name what refuses, in the operator's words.`,
      );
    }
    if (edge.kind === 'contributes-to' && edge.whenAbsent !== undefined) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares "${edge.moduleId}:${edge.name}" ` +
          `as \`contributes-to\` with a \`whenAbsent\` — a push into an ungated registry ` +
          `degrades nothing, so either drop the sentence or the edge is a pull and the ` +
          `kind is \`degrades-without\`.`,
      );
    }
  }
}

/**
 * The `errorCodes` refusals (feature 090,
 * `contracts/error-code-declaration.md` §2, first layer).
 *
 * They live here rather than in the schema for the reason the activation rules
 * do: two of them are cross-element — a duplicate is a relationship between two
 * entries, which an element schema cannot see — and every message has to name
 * the module the author is looking at. All four fire on import, on the author's
 * machine, with no instance and no database.
 *
 * What this layer deliberately does **not** refuse is a code **another** module
 * declares. It sees one manifest and cannot see a second, so a partial refusal
 * here called "the collision rule" would be a green that means "not looking".
 * The collision rule is composition's (§3), and an in-repository collision is
 * refused before that, in CI.
 *
 * Nor does it refuse a code that is a member of `ERROR_CODES`. After feature
 * 090's migration every core module's declarations are members of it, so such a
 * rule would refuse the platform's own manifests; there is no origin field to
 * condition it on, and adding one would be a self-certified exemption issued by
 * the measured party.
 */
/**
 * The organization-permission rules `defineModuleManifest` can decide from one
 * manifest (`contracts/organization-permissions-manifest.md` §1; research R-2):
 * the code's shape, its namespace, and no code twice. Whether a code is also an
 * operator code, enforced somewhere and labelled in every language needs the
 * whole tree, and is the permission inventory's.
 */
function assertOrganizationPermissionRules(m: ModuleManifest): void {
  const seen = new Set<string>();
  for (const declaration of m.organizationPermissions ?? []) {
    const code = declaration.code;
    if (!ORGANIZATION_PERMISSION_CODE.test(code)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares organization permission ` +
          `"${code}", which is not \`<module>.<action>\` in lower snake case ` +
          `(${String(ORGANIZATION_PERMISSION_CODE)}) — the operator vocabulary is ` +
          '`<area>:<action>`, and the two never meet.',
      );
    }
    if (code.slice(0, code.indexOf('.')) !== m.id) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares organization permission ` +
          `"${code}", which is outside its own namespace ("${m.id}.<action>") — a ` +
          'code is declared by the module whose buyer action it gates.',
      );
    }
    if (seen.has(code)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares organization permission ` +
          `"${code}" twice — one code has one label, one description and one default.`,
      );
    }
    seen.add(code);
  }
}

function assertErrorCodeRules(m: ModuleManifest): void {
  const seenCodes = new Set<string>();
  for (const declaration of m.errorCodes ?? []) {
    if (!errorCodeRe.test(declaration.code)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares error code ` +
          `"${declaration.code}", which is not SCREAMING_SNAKE_CASE ` +
          `(${String(errorCodeRe)}) — the code travels verbatim on the wire and ` +
          'is the tail of the `errors.<CODE>` key its sentence is written under.',
      );
    }
    if (seenCodes.has(declaration.code)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares error code ` +
          `"${declaration.code}" twice — one code has one owner and one sentence, ` +
          'so the second entry can only disagree with the first.',
      );
    }
    seenCodes.add(declaration.code);

    const seenTokens = new Set<string>();
    for (const token of declaration.tokens ?? []) {
      if (!errorCodeTokenRe.test(token)) {
        throw new Error(
          `[contracts/modules] manifest "${m.id}" declares refusal token "${token}" ` +
            `under "${declaration.code}", which does not match ${String(errorCodeTokenRe)} — ` +
            'the token is the tail of `errors.<CODE>.<token>` and a key that does not ' +
            'parse is a key nothing reads.',
        );
      }
      if (seenTokens.has(token)) {
        throw new Error(
          `[contracts/modules] manifest "${m.id}" declares refusal token "${token}" ` +
            `twice under "${declaration.code}" — one token is one sentence.`,
        );
      }
      seenTokens.add(token);
    }
  }
}

/**
 * The four block-declaration rules (feature 096,
 * `specs/096-page-builder-block-ownership/contracts/block-definition.md` §1).
 *
 * They live here rather than in the schema for the reason the activation rules
 * do: each is cross-field — one reads a block's `name` against the outer `id`,
 * one reads its `category` against the manifest's own `blockCategories`, one
 * reads those declarations against each other — and every message has to name
 * the module the author is looking at. They fire on
 * import, on the author's machine, with no instance and no database, which
 * matters more here than anywhere else in this file: a block name is written
 * into `jsonb` and never rewritten, so a wrong one caught in CI has already
 * been typed into a manifest, and one caught after a release is permanent.
 *
 * `check:block-names` re-derives rules 1–3 for a manifest built without this
 * helper — the same belt-and-braces `check-port-dependencies.ts` applies to
 * `nonBindingDependencies`.
 *
 * **What this layer cannot decide is anything about a second manifest**, and
 * the limit is the one `assertErrorCodeRules` states for itself. Two modules
 * declaring one block name is composition's question and the check's; two
 * modules declaring one `(key, context)` category is neither, because it is
 * **normal and merges** — `contracts/block-definition.md` §1.1 is the ruling,
 * the total order the merge resolves by and the two CI signals that hold
 * in-tree modules to agreeing. Nothing here restates it.
 *
 * Rule 2 is therefore enforced **within the declaring manifest**, and per
 * **context**: a block's category must be declared beside it, for every one of
 * the block's `contexts`. That is what FR-009 asks for — a contributor declares
 * the section in its own manifest instead of editing a shared map — and the
 * per-context reading is T107's correction to Phase 1, which shipped "at least
 * one". Under the weaker reading a block declared for `cms` and `email` whose
 * section exists only in `cms` is uninsertable in the e-mail palette with no
 * error anywhere, which is FR-009's silent-loss shape one level down.
 */
function assertBlockRules(m: ModuleManifest): void {
  // 4. One author, one section, one record. Judged first, and before any block
  //    is read: a block is judged *against* `blockCategories`, so measuring it
  //    against a set that contradicts itself reports the wrong defect. Unlike a
  //    cross-module duplicate — which is normal and merges (§1.1) — this one
  //    has a single author and is decidable where it is written.
  const declaredSections = new Set<string>();
  for (const category of m.blockCategories ?? []) {
    for (const context of category.contexts) {
      const pair = `${category.key}\u0000${context}`;
      if (declaredSections.has(pair)) {
        throw new Error(
          `[contracts/modules] manifest "${m.id}" declares the palette section ` +
            `"${category.key}" twice for context "${context}" — a section is one record, ` +
            'resolved as one record, so a manifest that states it twice has stated a ' +
            'title, a weight and a visibility for nobody to reconcile.',
        );
      }
      declaredSections.add(pair);
    }
  }

  for (const block of m.blocks ?? []) {
    // 0. The grammar, before anything reads a segment of it. A name with no
    //    separator has no owner segment to compare against `id`, so a message
    //    about ownership would be a message about the wrong thing. The schema
    //    refuses it too (`BlockDefinitionSchema`), and parses last; this is the
    //    copy that names the module, exactly as `assertErrorCodeRules` re-tests
    //    `errorCodeRe`.
    if (!blockNameRe.test(block.name)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares block "${block.name}", which is ` +
          `not a namespaced block name (${String(blockNameRe)}) — the name is persisted ` +
          'into `jsonb` and its owner segment is the only link between a stored node and ' +
          'the module that can render it.',
      );
    }

    // 1. One block, one owner, stated once. The owner is the name's first
    //    segment and there is no `ownerModule` field to disagree with it.
    const owner = block.name.slice(0, block.name.indexOf('.'));
    if (owner !== m.id) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares block "${block.name}", whose ` +
          `owner segment "${owner}" is not this module's id — a block has exactly one ` +
          'owner and the name is where that owner is stated, so declaring it here would ' +
          `make "${owner}" unable to own its own block.`,
      );
    }

    // 2. A block offered on no surface. Refused before the category, which
    //    cannot be judged without the contexts to judge it against.
    if (block.contexts.length === 0) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares block "${block.name}" with an ` +
          'empty `contexts` — a block offered on no surface appears in no palette, which ' +
          'is a declaration with no reader.',
      );
    }

    // 3. The category is a declared key, not free text, and it is declared for
    //    **every** one of the block's contexts (T107). The block's own order is
    //    what the message names, so an author fixing two missing contexts is
    //    sent to the first of them rather than to whichever the set iterated.
    const missingContext = block.contexts.find(
      (context) =>
        !(m.blockCategories ?? []).some(
          (category) =>
            category.key === block.category && category.contexts.includes(context),
        ),
    );
    if (missingContext !== undefined) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares block "${block.name}" in ` +
          `category "${block.category}", which this manifest does not declare in ` +
          `\`blockCategories\` for context "${missingContext}" — a block's section is ` +
          'declared beside it for every context the block is offered in, or the block ' +
          'is uninsertable in that palette with no error anywhere.',
      );
    }
  }
}

/**
 * The two `demo.after` refusals (feature 113,
 * `contracts/module-demo-data-layer.md` §4.3–§4.4).
 *
 * They sit beside the rules above for the reason those give: both are
 * cross-field — one reads an entry against the outer `id`, one reads the
 * entries against each other — and the message has to name the module the
 * author is looking at. The element regex applies per element and can see
 * neither.
 *
 * What this layer deliberately does **not** refuse is an `after` naming a
 * module that is not installed. §4.4 rules that such an entry orders nothing
 * and is not a finding, and this layer sees one manifest, so a rule keyed on
 * "is that module here" would be a green that means "not looking" in a client's
 * instance and a false red in a partial one.
 */
function assertDemoRules(m: ModuleManifest): void {
  if (m.demo === undefined || m.demo === false) return;
  const seen = new Set<string>();
  for (const after of m.demo.after ?? []) {
    if (after === m.id) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares \`demo.after\` on itself ` +
          `(forbidden) — the list orders this module's demo against *other* modules', ` +
          'and a self-entry orders nothing.',
      );
    }
    if (seen.has(after)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares \`demo.after\` "${after}" ` +
          'twice — one ordering preference is stated once, so the second entry can ' +
          'only agree with the first.',
      );
    }
    seen.add(after);
  }
}

/**
 * A module declares only the environment inputs it **owns**
 * (`specs/117-instance-bring-up/` FR-002, `contracts/environment-inputs.md`
 * §R2.2).
 *
 * The rule this refuses is the one an author gets wrong by being helpful. Of
 * the 28 variables the module tree reads, 7 are the platform's — `NODE_ENV`,
 * `BACKEND_ROLE`, `STOREFRONT_BASE_URL`, `PUBLIC_API_BASE_URL`,
 * `BACKEND_PUBLIC_URL`, `REVALIDATE_SECRET` and
 * `SETTINGS_SECRET_ENCRYPTION_KEY` — read by thirty modules between them, and an
 * author declaring what their module reads rather than what it owns writes the
 * same fact into thirty manifests with thirty `describes`. Whichever a reader
 * reaches first wins, and the other twenty-nine drift.
 *
 * It is refused **here**, in one manifest, at import time, because that is
 * everything this layer can decide on its own: an `owner` naming another module
 * or the platform is wrong whatever the rest of the estate holds. What it
 * cannot decide — whether the name is one the *platform* already declares — is
 * `check:env-inputs`' `module-declares-a-platform-input`, which needs the
 * platform's declaration to answer.
 */
function assertEnvironmentInputRules(m: ModuleManifest): void {
  for (const input of m.env ?? []) {
    const owner = input.owner;
    if (owner.kind === 'module' && owner.moduleId === m.id) continue;
    const declared =
      owner.kind === 'module'
        ? `the module "${owner.moduleId}"`
        : owner.kind === 'application'
          ? `the ${owner.application} application`
          : 'the platform';
    throw new Error(
      `[contracts/modules] manifest "${m.id}" declares the environment input ` +
        `"${input.name}" as owned by ${declared} — a module declares only what it owns. ` +
        `A read of somebody else's input is satisfied by *their* declaration; declaring ` +
        `it here would be one fact with two homes and two descriptions.`,
    );
  }
}

/**
 * `specs/176-command-hooks-outbox/` FR-010 — one action is declared once per
 * manifest. A second entry would offer the union of two phase lists nobody
 * wrote as one, so it is refused with the module and the action named.
 */
function assertHookableActionRules(m: ModuleManifest): void {
  const seen = new Set<string>();
  for (const declaration of m.hookableActions ?? []) {
    if (seen.has(declaration.action)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" declares hookable action "${declaration.action}" ` +
          'twice. List each action once, with every phase it offers.',
      );
    }
    seen.add(declaration.action);
  }
  const buyer = new Set<string>();
  for (const action of m.buyerSelfServiceActions ?? []) {
    if (buyer.has(action)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" lists buyer self-service action "${action}" twice. List each action once.`,
      );
    }
    buyer.add(action);
  }
  // `specs/189-command-middleware/` D-296.15 — one grant per listed call.
  const calls = new Set<string>();
  for (const action of m.buyerSelfServiceCalls ?? []) {
    if (calls.has(action)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" lists buyer self-service call "${action}" twice. List each action once.`,
      );
    }
    calls.add(action);
  }
  const ruleCheck = new Set<string>();
  for (const action of m.ruleCheckActions ?? []) {
    if (ruleCheck.has(action)) {
      throw new Error(`[contracts/modules] manifest "${m.id}" lists rule-check action "${action}" twice. List each action once.`);
    }
    if (seen.has(action)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" lists rule-check action "${action}", which it also declares hookable. ` +
          'A rule-check-only action is never hookable (FR-113): drop it from one of the two lists.',
      );
    }
    ruleCheck.add(action);
  }
  // `specs/189-command-middleware/` D-296.13 — an erasure is never a writer a
  // narrowed rule reaches, so it is never a rule-check action either.
  const erasures = new Set<string>();
  for (const action of m.erasureActions ?? []) {
    if (erasures.has(action)) {
      throw new Error(`[contracts/modules] manifest "${m.id}" lists erasure action "${action}" twice. List each action once.`);
    }
    if (ruleCheck.has(action)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" lists erasure action "${action}", which it also lists in ruleCheckActions. ` +
          'An erasure is never held to a narrowed rule (constitution XV): drop it from one of the two lists.',
      );
    }
    erasures.add(action);
  }
}

/**
 * Identity-with-validation helper for module authors. Modules export a
 * single `manifest` constant via this helper so TypeScript inference is
 * preserved and the loader can ingest the validated payload directly.
 */
export function defineModuleManifest(m: ModuleManifest): ModuleManifest {
  // `specs/189-command-middleware/contracts/module-origin.md` §3 — origin is
  // where the loader found the module, never something it says about itself.
  // The schema is not strict, so the key would be stripped silently and its
  // author would believe it did something.
  if (Object.prototype.hasOwnProperty.call(m, 'origin')) {
    throw new Error(
      `[contracts/modules] manifest "${m.id}" declares an \`origin\`. A module's origin is derived ` +
        'from where the platform found it and cannot be declared ' +
        '(specs/189-command-middleware/contracts/module-origin.md). Remove the key.',
    );
  }
  // Reject self-dependencies up front — Zod's array regex doesn't catch
  // this because the id field's regex applies independently per element.
  if (m.dependencies.includes(m.id)) {
    throw new Error(
      `[contracts/modules] manifest "${m.id}" depends on itself (forbidden).`,
    );
  }
  // Settings manifest's moduleCode must equal the outer id.
  if (m.settings && m.settings.moduleCode !== m.id) {
    throw new Error(
      `[contracts/modules] manifest "${m.id}" carries a settings ` +
        `manifest with moduleCode "${m.settings.moduleCode}" (must match).`,
    );
  }
  if (m.activation !== undefined) {
    assertActivationRules(m.id, m.activation);
  }
  for (const edge of m.acknowledgedDependencies ?? []) {
    if (edge.moduleId === m.id) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" acknowledges a dependency on ` +
          `itself (forbidden).`,
      );
    }
    // An acknowledged edge is a declaration that the ordinary one is
    // impossible. Where both are present the ordinary one already carries the
    // install order *and* the refusal, and the acknowledgement is a second
    // record of the same edge that nothing keeps in step.
    if (m.dependencies.includes(edge.moduleId)) {
      throw new Error(
        `[contracts/modules] manifest "${m.id}" acknowledges "${edge.moduleId}", ` +
          `which it already declares in \`dependencies\` — the acknowledgement is ` +
          `for edges that cannot be declared, so drop one of the two.`,
      );
    }
  }
  assertNonBindingRules(m);
  assertCapabilityRules(m);
  assertErrorCodeRules(m);
  assertOrganizationPermissionRules(m);
  assertBlockRules(m);
  assertDemoRules(m);
  assertEnvironmentInputRules(m);
  assertHookableActionRules(m);
  assertEntityExtensionRules(m);
  assertCommandMiddlewareRules(m);
  assertAdminFormManifestRules(m);
  assertPolicyPointRules(m);
  return ModuleManifestSchema.parse(m);
}

// ---------------------------------------------------------------------------
// Lifecycle hook types (TypeScript-level only — no Zod schema)
// ---------------------------------------------------------------------------

/**
 * Logger surface a hook may use. Implementations attach the module id as a
 * tag at the orchestrator level so the hook author writes plain messages.
 *
 * **This is not `ctx.log`.** It is the logger of the three surfaces below — the
 * install/uninstall hook context and the two lifecycle-participant events — all
 * of which the orchestrator calls, and it takes a message and nothing else.
 * `ModuleContext.log`, which a module writes to from `registerModule`, is a
 * `PlatformLogger` (`@endora-commerce/platform/kernel`) and takes a bound object
 * first: `ctx.log.info({ orderId }, 'message')`.
 *
 * The two used to share this name, which is how a scaffolded module came to
 * call `ctx.log.info('…')` with one argument against a two-argument type. Keep
 * the shapes' names apart; they are not interchangeable in either direction.
 */
export interface ModuleLifecycleLogger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

/**
 * Context passed to install/uninstall hooks. The orchestrator owns the
 * lifetime of every field — hooks MUST use the provided `em` rather than
 * forking their own, so writes participate in the same transaction.
 */
export interface ModuleLifecycleContext<EM = unknown, Redis = unknown> {
  em: EM;
  redis: Redis;
  log: ModuleLifecycleLogger;
  module: { id: string; version: string };
}

export type ModuleInstallHook<EM = unknown, Redis = unknown> = (
  ctx: ModuleLifecycleContext<EM, Redis>,
) => Promise<void>;

export type ModuleUninstallHook<EM = unknown, Redis = unknown> = (
  ctx: ModuleLifecycleContext<EM, Redis> & { hard: boolean },
) => Promise<void>;

// ---------------------------------------------------------------------------
// Lifecycle participants (feature 080, T036a / D-159)
// ---------------------------------------------------------------------------

/**
 * What a participant is told when **another** module is installed.
 *
 * `moduleId` is the module the operator asked to install, never the
 * participant's own — that is the whole difference between this and an install
 * hook, and it is why a participant could not be one. An install hook answers
 * *"my module is arriving"*; a participant answers *"a module is arriving and I
 * keep a projection of every module".*
 */
export interface ModuleInstalledEvent<EM = unknown> {
  /** The module being installed. */
  moduleId: string;
  /** That module's manifest, already validated. */
  manifest: ModuleManifest;
  /**
   * The directory holding that module's manifest file — what a participant
   * that reads the module's own files off disk (bundles, templates) joins its
   * relative directory onto.
   */
  modulePath: string;
  /**
   * The orchestrator's EntityManager. A participant MUST write through it
   * rather than forking its own, so its rows join the operation the orchestrator
   * is performing instead of committing beside it.
   */
  em: EM;
  log: ModuleLifecycleLogger;
}

/**
 * What a participant is told when another module is **hard**-uninstalled.
 *
 * A soft uninstall never reaches a participant: soft preserves the module's
 * data so a re-install picks it up unchanged, and a projection of the manifest
 * is data on those terms.
 */
export interface ModuleHardUninstalledEvent<EM = unknown> {
  /** The module being removed. */
  moduleId: string;
  /**
   * That module's manifest, or `null` when the registry holds a row for a
   * module whose manifest is no longer on this instance — an orphan. Removing a
   * projection is exactly the case that must still work then, so the manifest
   * is nullable here and not on the install side.
   */
  manifest: ModuleManifest | null;
  /** The orchestrator's EntityManager — see {@link ModuleInstalledEvent.em}. */
  em: EM;
  log: ModuleLifecycleLogger;
}

/**
 * A module's declared interest in **every other module's** lifecycle.
 *
 * Two modules keep a table that projects what the manifests declare — `_i18n`
 * projects `manifest.i18n` into `translation_bundles`, `admin_actions` projects
 * `manifest.actions` into `module_actions` — and both projections have to move
 * when *any* module is installed or hard-uninstalled. That is not an install
 * hook (which fires for its own module) and it cannot be a port (the lifecycle
 * orchestrator serves a platform command, which composes no container to
 * resolve one from). It is a third export of `manifest.ts`, walked by the same
 * generator, so it reaches core, overlay and an installed package on identical
 * terms.
 *
 * **Both methods are required**, deliberately. Feature detection through an
 * optional method is what D-97.3 refuses on a published port, and the reason
 * carries here: a participant with nothing to do on one edge writes an empty
 * body, which is a decision a reader can see, while an omitted method is
 * indistinguishable from one somebody forgot.
 *
 * Keep the implementation in `manifest.ts` **light** — `await import()` the
 * service the body needs. The generated manifest index is imported by the check
 * scripts and by `src/db/configured-migrations.ts`, so a participant that
 * statically imported an ORM-dependent service graph would pull it into every
 * one of them.
 */
export interface ModuleLifecycleParticipant<EM = unknown> {
  /**
   * Runs after the installed module's settings are reconciled and before its
   * own install hook. A throw aborts the install and reverts its migrations,
   * which is the property FR-016 rests on: an operator installing a module with
   * an unreadable bundle is told while they can still choose not to install it.
   */
  onModuleInstalled(event: ModuleInstalledEvent<EM>): Promise<void>;
  /** Runs on `uninstall --hard` only. */
  onModuleHardUninstalled(event: ModuleHardUninstalledEvent<EM>): Promise<void>;
}

// ---------------------------------------------------------------------------
// Module CLI commands (feature 080, T042b / D-160.9)
// ---------------------------------------------------------------------------

/**
 * The shape a command's name has to take: lowercase, hyphen-separated.
 *
 * A command is addressed as `<module id> <command name>` on the host's argv, so
 * the name shares the module id's alphabet minus the underscore — an operator
 * types `carts abandonment-sweep`, and `check:naming`'s route-segment rule is
 * the same shape for the same reason. The host validates against this rather
 * than accepting whatever a package declared: a name with a space in it is
 * unaddressable, and a name that differs from the one printed by `--list` is
 * worse than one that is refused.
 */
export const MODULE_CLI_COMMAND_NAME_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * What a command handler is given.
 *
 * `ctx` is the module's own `ModuleContext` — a kernel type this package
 * deliberately does not import, so it arrives through the generic exactly as an
 * `EntityManager` does on the lifecycle hooks above. A handler resolves what it
 * needs from it with
 * `lazyPort<T>(ctx, 'literalName')`, character-for-character what `backend.ts`
 * writes, which is what keeps `check:port-dependencies` able to see the edge. A
 * cradle read would be invisible to it.
 *
 * `out` and `err` are the command's interface, injected rather than reached for:
 * a handler that writes to `process.stdout` directly cannot be driven from a
 * test without capturing the process's streams, and the host is the one place
 * that knows whether this invocation has a terminal.
 */
export interface ModuleCliCommandContext<Ctx = unknown> {
  /** The module's own composed `ModuleContext`. */
  ctx: Ctx;
  /** Everything the operator typed after `<module id> <command name>`. */
  argv: readonly string[];
  /** One line of human-readable output. The host adds the newline. */
  out(line: string): void;
  /** One line of diagnostics. The host adds the newline. */
  err(line: string): void;
}

/**
 * An operator command a module declares and **the host runs** (D-160.9).
 *
 * Checked against Magento 2, which is this repository's module benchmark: a
 * Magento module ships a command class plus a declaration in its `di.xml` under
 * `CommandListInterface`, and `bin/magento` — the host binary — bootstraps the
 * application and constructs each command with its dependencies injected. The
 * module never bootstraps the host. That is one-to-one with what D-157.8 had
 * already ruled here: the command is declared where `installHook` is declared,
 * an export of the module's `manifest.ts`, picked up by the same tree walk, and
 * one shape covers core, overlay and package.
 *
 * A package could not do it any other way. A file under `node_modules` can name
 * no specifier that resolves to the instance's `backend/src/composition.ts`, and
 * a core script that names it creates a module → root → module cycle. So the
 * invocation inverts: the host composes once and calls the module.
 *
 * **It is not a Command Bus Command** (Constitution XIII), and the field is
 * spelled `cliCommands` rather than `commands` so that the two cannot be read
 * for one another — `backend/src/commands/` and every module's own `commands/`
 * directory already hold the audited domain writes. A CLI command that performs
 * a domain write runs one of those, resolved from `ctx`, exactly as a route
 * handler does.
 *
 * Keep the declaration in `manifest.ts` **light**, for the reason
 * {@link ModuleLifecycleParticipant} gives: the generated manifest index is
 * imported by the check scripts and by `src/db/configured-migrations.ts`, so
 * `run` should `await import()` the file that holds the body rather than
 * pulling a service graph into all of them.
 */
export interface ModuleCliCommand<Ctx = unknown> {
  /** Unique within the module. Must match {@link MODULE_CLI_COMMAND_NAME_RE}. */
  name: string;
  /** One line, printed by the host's `--list`. Written for an operator. */
  summary: string;
  /**
   * The full usage text, printed by the host for `--help`.
   *
   * A **data property**, not a method, and answered by the host **before it
   * composes**: `--list` and `--help` are questions about the declaration, and
   * a tool has to be able to say what it does before it can do it. D-102 made
   * that a condition rather than a nicety for `audit_logs read` — its credential
   * is host access, not a working connection string — and the same property is
   * why D-157.8 rejected path-convention dispatch, which *"nothing can list …
   * for `--help`"*.
   *
   * Omit it and the host prints {@link summary}. An optional *data* property is
   * outside what D-97.3 refuses: that rule is about optional **methods** on a
   * published port, where `lazyPort`'s proxy makes feature detection impossible
   * by construction.
   */
  help?: string;
  /**
   * The body. Returns the process exit code — `0` for success, non-zero for a
   * failure the command itself detected (bad argv, a strict-mode violation).
   *
   * Required to return one rather than `void`: a command that means "1" and
   * returns nothing is indistinguishable from one that succeeded, and the shell
   * that runs it in a deploy hook reads only the code.
   *
   * A throw is the other failure channel and needs no handling here: the host
   * reports it and exits non-zero. In particular a command must **not** wrap a
   * port call in a `catch` — that swallows `ModuleDisabledError` and turns
   * fail-closed into fail-open (`check:port-catches`).
   */
  run(context: ModuleCliCommandContext<Ctx>): Promise<number>;
}

// ---------------------------------------------------------------------------
// Recent-activity eligibility (feature 080, T042j / D-163.1)
// ---------------------------------------------------------------------------

/**
 * The shape an audit action token has: `<object>.<verb>`, both snake_case.
 *
 * `product.create`, `stock_level.bulk_import`, `prompt_action.execute`. It is
 * the value stored in `audit_log_entries.action`, and it is matched here rather
 * than accepted as any string because the declaration is the *only* thing that
 * puts a token into the dashboard query's `$in` — a typo used to be caught by a
 * reviewer reading a hand-written array, and there is no array to read now.
 *
 * naming:allow-snake-case — the token is persisted verbatim in
 * `audit_log_entries.action` and is written by `Command.action`, so this is the
 * existing wire value rather than a new API field.
 */
export const auditActionRe = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;

/**
 * One audit action a module offers to the admin home dashboard's
 * recent-activity card.
 *
 * `labelKey` is **relative to the declaring module's i18n namespace**, exactly
 * as a command-palette action's `labelKey` is: the module ships
 * `activity.verb.product.create` in its own `i18n/en.json` and `pl.json`, the
 * card resolves it as `t('<moduleId>', '<labelKey>')`. That is what lets a
 * third-party package render a verb in the operator's language without the host
 * shipping a string for it.
 *
 * `icon` comes from {@link KnownIconNameSchema}, so the admin maps it through
 * the one `icon-map.ts` it already has and a package cannot name a component
 * the SPA does not bundle.
 */
export const RecentActivityEntrySchema = z.object({
  /** The `audit_log_entries.action` token, e.g. `product.create`. */
  action: z.string().regex(auditActionRe),
  icon: KnownIconNameSchema,
  /** Module-namespace-relative i18n key for the verb, e.g. `activity.verb.product.create`. */
  labelKey: z.string().min(1).max(255),
});
export type RecentActivityEntry = z.infer<typeof RecentActivityEntrySchema>;

/**
 * A module's declaration that its activity is **eligible** for the dashboard's
 * recent-activity card — D-163.1, the first of the ruling's two axes.
 *
 * It is a declaration and not a decision. Whether a declared module's rows
 * actually appear is the operator's, held in
 * {@link recentActivityVisibilitySettingCode}'s Setting and defaulting to
 * visible — Constitution XVII's two-axis shape applied to a narrower object.
 * Neither axis overwrites the other: a module author cannot put entries on
 * somebody's home screen by fiat, and an operator cannot be surprised by a card
 * they did not configure.
 *
 * It replaces four hand-maintained tables that had already drifted apart inside
 * core (D-163): the server allow-list that filtered the dashboard query, the
 * action → module prefix map, the route's `module` enum and the admin's
 * `ACTIVITY_RENDERING`. Every one of them is derived from this now, so a
 * package's row reaches the card and a fifth hand-written entry has nowhere to
 * be written.
 *
 * Declared as an export of `manifest.ts` beside `installHook`,
 * `lifecycleParticipant` and `cliCommands`, walked by the same generator, so
 * core, overlay and an installed package declare one on identical terms.
 */
export const ModuleRecentActivitySchema = z.object({
  entries: z.array(RecentActivityEntrySchema).min(1),
});
export type ModuleRecentActivity = z.infer<typeof ModuleRecentActivitySchema>;

/**
 * Identity-with-validation helper for module authors, the twin of
 * {@link defineModuleManifest}.
 */
export function defineModuleRecentActivity(
  declaration: ModuleRecentActivity,
): ModuleRecentActivity {
  return ModuleRecentActivitySchema.parse(declaration);
}

/** The suffix every recent-activity visibility Setting code ends in. */
export const RECENT_ACTIVITY_VISIBILITY_SETTING_SUFFIX = 'recent_activity_visible';

/**
 * Raised when a module's id cannot carry a Setting code — see
 * {@link recentActivityVisibilitySettingCode}.
 */
export class RecentActivitySettingCodeInvalid extends Error {
  override readonly name = 'RecentActivitySettingCodeInvalid';
}

/**
 * The Setting that holds the operator's choice for one declaring module.
 *
 * **Derived, never declared.** `activation.settingCode` is declared because a
 * module that already shipped an ad-hoc control had to be able to adopt it;
 * there is no such history here, and a declared code would be a fifth place a
 * module could disagree with the platform about its own name. D-163.1 also
 * fixes the default — visible — so there is nothing else for a declaration to
 * carry.
 */
export function recentActivityVisibilitySettingCode(moduleId: string): string {
  const code = `${moduleId}.${RECENT_ACTIVITY_VISIBILITY_SETTING_SUFFIX}`;
  if (!settingCodeRe.test(code)) {
    throw new RecentActivitySettingCodeInvalid(
      `[contracts/modules] module "${moduleId}" declares recent-activity eligibility, but ` +
        `"${code}" is not a valid setting code. A platform-internal module id (leading ` +
        `underscore) cannot own one; the card is for a domain module's activity.`,
    );
  }
  return code;
}

/**
 * The settings manifest the platform reconciles for a module, which is the
 * module's own declaration plus the one Setting its recent-activity eligibility
 * implies.
 *
 * Two callers and one derivation, deliberately (D-100): the boot reconcile
 * walks every shipped module's settings, and the lifecycle orchestrator's
 * `install` reconciles exactly the arriving module's. A package has only the
 * second — since D-157.6(b) `install` is its sole author — so a second copy of
 * this merge would mean a packaged module's control existing on one path and
 * not the other.
 *
 * Returns `undefined` when the module declares neither, so a caller can keep
 * treating "no settings" as an absent value.
 */
export function settingsManifestWithRecentActivity(
  manifest: ModuleManifest,
  recentActivity: ModuleRecentActivity | undefined,
): ModuleSettingsManifest | undefined {
  if (!recentActivity) return manifest.settings;
  const entry: SettingManifestEntry = {
    code: recentActivityVisibilitySettingCode(manifest.id),
    name: `${manifest.name}: show activity on the dashboard`,
    description:
      `Whether ${manifest.name}'s entries appear on the admin home dashboard's Recent ` +
      'Activity card. Switching it off hides them from that card only — the audit trail ' +
      'itself is unchanged and the entries stay on the audit-log screen.',
    valueType: 'boolean',
    defaultValue: true,
    // Managed on /platform/modules beside the module's activation control, the
    // surface an operator already uses for exactly this kind of choice. A
    // second control on the generic Settings screen would be two doors onto one
    // decision.
    hidden: true,
    ...(manifest.settings?.groups[0]?.code
      ? { groupCode: manifest.settings.groups[0].code }
      : {}),
  };
  if (!manifest.settings) {
    return {
      moduleCode: manifest.id,
      groups: [{ code: manifest.id, name: manifest.name }],
      settings: [{ ...entry, groupCode: manifest.id }],
    };
  }
  if (manifest.settings.settings.some((s) => s.code === entry.code)) {
    return manifest.settings;
  }
  return {
    ...manifest.settings,
    settings: [...manifest.settings.settings, entry],
  };
}

/**
 * The two properties of a module-registry entry the boot settings reconcile
 * reads — see {@link SettingsManifestCollectionPort}.
 */
export interface SettingsManifestSource {
  readonly manifest: ModuleManifest;
  /**
   * The module's recent-activity eligibility (feature 080, T042j / D-163.1).
   * It implies one Setting — the operator's choice of whether this module's
   * entries reach the dashboard card — which is derived rather than declared,
   * so a module that adds the eligibility export gets the control with it.
   */
  readonly recentActivity?: ModuleRecentActivity | undefined;
}

/**
 * Container name: `settingsManifestCollectionPort`. Owner: `settings`.
 *
 * The boot-time reconcile's input list, assembled from the module registry the
 * caller hands in.
 *
 * **Two owners, one list, and that is why this is a port.** Which modules a
 * deployment ships is a composition-root input — core plus this deployment's
 * overlay modules, never an installed package — so the registry arrives as an
 * argument. How that registry becomes a reconcile list is `settings`' own rule:
 * the settings module's manifest goes first, because every other manifest's
 * entries fall back to its `general` group and the group has to exist before
 * they are inserted, and each module code appears exactly once. A root that
 * imported the derivation would be a root that has to be edited when the rule
 * changes, and there are two of them.
 *
 * Nothing is gated on the module axis here on purpose: a module that is
 * switched off keeps its settings rows and keeps its group on `/settings`,
 * because a deactivation is not an uninstall (Constitution XVII) and the
 * operator has to be able to switch it back on.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError`. It is resolved once, at boot, where a throw ends the
 * process rather than answering a request, which is the ruled-correct
 * behaviour for a composition that cannot be what the code says it is. Whether
 * `settings` has an off state at all is its manifest's `activation` to say, not
 * this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface SettingsManifestCollectionPort {
  collect(registry: ReadonlyArray<SettingsManifestSource>): ModuleSettingsManifest[];
}

/** Aggregate of what a module's `manifest.ts` may export at runtime. */
export interface ModuleManifestExports<EM = unknown, Redis = unknown, Ctx = unknown> {
  manifest: ModuleManifest;
  installHook?: ModuleInstallHook<EM, Redis>;
  uninstallHook?: ModuleUninstallHook<EM, Redis>;
  /**
   * This module's interest in every *other* module's lifecycle — see
   * {@link ModuleLifecycleParticipant}. Additive and optional: the modules that
   * declare one are the two that keep a projection of the manifest set, and
   * every other module's `manifest.ts` is unchanged.
   */
  lifecycleParticipant?: ModuleLifecycleParticipant<EM>;
  /**
   * The operator commands this module declares — see {@link ModuleCliCommand}.
   * Additive and optional: a module with no operator command exports nothing
   * and is unchanged.
   */
  cliCommands?: readonly ModuleCliCommand<Ctx>[];
  /**
   * This module's declaration that its activity is eligible for the admin home
   * dashboard's recent-activity card — see {@link ModuleRecentActivitySchema}.
   * Additive and optional: a module that declares none contributes no token,
   * owns no visibility Setting and is unchanged.
   */
  recentActivity?: ModuleRecentActivity;
}

// ---------------------------------------------------------------------------
// Registry record
// ---------------------------------------------------------------------------

export const RegistryStateSchema = z.enum([
  'installing',
  'installed',
  'disabled',
  'uninstalled',
]);
export type RegistryState = z.infer<typeof RegistryStateSchema>;

/** Persisted shape of a row in `module_registrations` (admin HTTP DTO). */
export const ModuleRegistryRecordSchema = z.object({
  moduleId: z.string().regex(moduleIdRe),
  state: RegistryStateSchema,
  version: z.string(),
  installedAt: z.iso.datetime(),
  lastStateChangeAt: z.iso.datetime(),
  lastInstallFailedAt: z.iso.datetime().nullable(),
  lastInstallError: z.string().nullable(),
});
export type ModuleRegistryRecord = z.infer<typeof ModuleRegistryRecordSchema>;

// ---------------------------------------------------------------------------
// Admin HTTP — `GET /api/v1/admin/modules` response shape
// ---------------------------------------------------------------------------

export const ModuleListItemFlagSchema = z.enum([
  'orphan',
  'pending-upgrade',
  'dep-missing',
  'dep-disabled',
]);
export type ModuleListItemFlag = z.infer<typeof ModuleListItemFlagSchema>;

export const ModuleListItemStateSchema = z.enum([
  'installing',
  'installed',
  'disabled',
  'uninstalled',
  'not-installed',
]);

export const ModuleListItemSchema = z.object({
  id: z.string(),
  /** The module's name and description, in the language the response is read in (issue #1809). */
  name: z.string(),
  description: z.string().nullable(),
  /**
   * Why the module cannot be switched off — its manifest's `activation.reason`,
   * in the language the response is read in — or `null` for a module that can
   * be (issue #1809). Optional on the wire so an older server still parses.
   */
  nonDeactivatableReason: z.string().nullable().optional(),
  /**
   * The manifest's `activation.keepsPersonalDataWhileOff`, as a boolean: the
   * switch-off confirmation says that this module's erasure duty waits until it
   * is switched on again. Optional on the wire so an older server still parses,
   * and absent reads as `false`.
   */
  keepsPersonalDataWhileOff: z.boolean().optional(),
  /**
   * When the module's erasure of anonymised customers' data last ran to the end (issue #3966); of several
   * passes, the oldest. `null` until each has run to the end once; absent for a module that registers none,
   * that is not installed, or whose runs could not be read.
   */
  erasureCompletedAt: z.iso.datetime().nullable().optional(),
  /** When its last run failed or left an account behind. Absent once the next one runs to the end. */
  erasureFailedAt: z.iso.datetime().optional(),
  version: z.object({
    registered: z.string().nullable(),
    onDisk: z.string().nullable(),
  }),
  state: ModuleListItemStateSchema,
  dependencies: z.array(z.string()),
  flags: z.array(ModuleListItemFlagSchema),
  installedAt: z.iso.datetime().nullable(),
  lastStateChangeAt: z.iso.datetime().nullable(),
});
export type ModuleListItem = z.infer<typeof ModuleListItemSchema>;

export const ModuleListResponseSchema = z.object({
  modules: z.array(ModuleListItemSchema),
});
export type ModuleListResponse = z.infer<typeof ModuleListResponseSchema>;

export const ModuleListQuerySchema = z.object({
  state: z
    .enum(['installing', 'installed', 'disabled', 'uninstalled'])
    .optional(),
  flag: z.enum(['orphan', 'pending-upgrade']).optional(),
});
export type ModuleListQuery = z.infer<typeof ModuleListQuerySchema>;

// ---------------------------------------------------------------------------
// Feature 073 — module presence projections
// ---------------------------------------------------------------------------

/**
 * One module's presence as the server computed it. `present` is the
 * conjunction of the two axes, precomputed server-side: neither frontend
 * recombines them, which is what makes "off means absent" one decision rather
 * than two implementations that can disagree.
 *
 * The axes stay separately visible because Constitution XVII requires the
 * Admin UI to render them differently — *installed but switched off* shows an
 * actionable control, *not available at platform level* shows absent or
 * blocked-with-a-reason.
 */
export const ModulePresenceSchema = z.object({
  id: z.string().regex(moduleIdRe),
  /** platformAvailable && operatorActivated. */
  present: z.boolean(),
  platformState: RegistryStateSchema.or(z.literal('not-installed')),
  /** The operator axis alone. */
  activated: z.boolean(),
  deactivatable: z.boolean(),
  /** The module's own declared reason, rendered next to the locked control. */
  nonDeactivatableReason: z.string().nullable(),
  /**
   * The modules that stand in the way of flipping this one now, by the rule the
   * activation write refuses with: while it is on, the present modules that need
   * it; while it is off, the absent modules it needs. Served to the admin only,
   * and only when there is one, so the switch can be disabled with the reason
   * instead of refused after the question (issue #3838).
   */
  activationBlockedBy: z.array(z.string().regex(moduleIdRe)).optional(),
});
export type ModulePresence = z.infer<typeof ModulePresenceSchema>;

/** `GET /api/v1/admin/module-presence` — every admin, no permission code. */
export const AdminModulePresenceResponseSchema = z.object({
  modules: z.array(ModulePresenceSchema),
  /**
   * The serving process is TTL-refreshing from PostgreSQL because its pub/sub
   * link is unhealthy, so this projection may lag a flip made elsewhere by up
   * to `FALLBACK_TTL_MS`. Reported rather than hidden: the platform screen has
   * to be able to say "this is stale" instead of quietly showing an operator a
   * state that is no longer true.
   */
  degraded: z.boolean(),
  /**
   * `specs/209-quote-led-crm/` R-11 — the global value of every boolean setting a **present**
   * module declares `surfaceFlag: true`, by code. Read by `whenSetting` on nav entries, palette
   * actions and zone contributions; a code absent here reads as the flag's declared default,
   * `false` (`surfaceConditionHolds`), and so does every code when the key itself is absent.
   * Display only: the routes behind those surfaces enforce the setting themselves.
   *
   * Optional on the wire type so a client of an older server — and every fixture written before
   * it existed — reads as "no flags"; this server always sends it.
   */
  surfaceFlags: SurfaceFlagsSchema.optional(),
});
export type AdminModulePresenceResponse = z.infer<
  typeof AdminModulePresenceResponseSchema
>;

/** The storefront needs no axis detail — only whether to render at all. */
export const StorefrontModulePresenceSchema = z.object({
  id: z.string().regex(moduleIdRe),
  present: z.boolean(),
});
export type StorefrontModulePresence = z.infer<
  typeof StorefrontModulePresenceSchema
>;

/** `GET /api/v1/storefront/module-presence` — public, tag `modules:presence`. */
export const StorefrontModulePresenceResponseSchema = z.object({
  modules: z.array(StorefrontModulePresenceSchema),
});
export type StorefrontModulePresenceResponse = z.infer<
  typeof StorefrontModulePresenceResponseSchema
>;

/**
 * `POST /api/v1/admin/modules/:id/activation` — the operator axis, and the
 * only door to it. The ordinary settings write path refuses an activation
 * code, so this endpoint's audited Command is where every flip is recorded.
 */
export const ModuleActivationRequestSchema = z.object({
  active: z.boolean(),
});
export type ModuleActivationRequest = z.infer<typeof ModuleActivationRequestSchema>;

/** The module's presence *after* the flip, so no client recomputes it. */
export const ModuleActivationResponseSchema = z.object({
  module: ModulePresenceSchema,
});
export type ModuleActivationResponse = z.infer<typeof ModuleActivationResponseSchema>;

/**
 * `GET /api/v1/admin/modules/:id/deactivation-impact` — the live half of the
 * confirmation an operator is shown before switching a module off.
 *
 * Feature 074's consequence rows are **static**: one sentence per present
 * dependent, taken from that dependent's `whenAbsent` declaration, so the
 * dialog can be rendered from the ledger with no database read. This response
 * carries the facts that only a live read can answer, and today there is
 * exactly one — how many people hold a second factor (the owner's ruling on
 * D-96.5).
 *
 * Three properties of the shape, each deliberate:
 *
 *  - **Named after the fact, not after the module.** `mfa` owns the table and
 *    answers the question through a port; the wire shape says what the number
 *    means. When a second module needs a live datum this becomes a list — one
 *    entry per fact — which is a change to make when there are two, not now
 *    (Constitution IV).
 *  - **Nullable, always.** `null` means "not available", not "zero": the module
 *    is already off, or the read failed. A count that cannot be fetched must
 *    never stop an operator switching a module off, so the caller renders the
 *    rest of the dialog and says the number is unavailable.
 *  - **Read while the module is still on.** The dialog precedes the flip, so
 *    the gate on the owning port is open when the question is asked. That is
 *    what makes a live count implementable at all — see `MfaEnrolmentCountPort`.
 */
export const ModuleDeactivationImpactSchema = z.object({
  moduleId: z.string().regex(moduleIdRe),
  /** Subjects with an active second factor; `null` when unavailable. */
  activeSecondFactorUsers: z
    .object({
      admins: z.number().int().nonnegative(),
      customers: z.number().int().nonnegative(),
    })
    .nullable(),
});
export type ModuleDeactivationImpact = z.infer<typeof ModuleDeactivationImpactSchema>;

// ---- Feature 060 — API interceptor diagnostics (read-only admin) ----------

/**
 * One row of the interceptor execution plan served by
 * `GET /api/v1/admin/api-interceptors`. Items are sorted in execution order:
 * target, then phase (pre before post), then order + (module, id) tie-break.
 */
export const apiInterceptorEntrySchema = z.object({
  /** Endpoint identity, e.g. `POST /api/v1/orders`. */
  target: z.string(),
  phase: z.enum(['pre', 'post']),
  order: z.number().int(),
  /** Owning module id — execution is lifecycle-gated on this module. */
  module: z.string(),
  /** Interceptor id, unique within the module. */
  id: z.string(),
  /** Live enabled state of the owning module at request time. */
  moduleEnabled: z.boolean(),
});
export type ApiInterceptorEntry = z.infer<typeof apiInterceptorEntrySchema>;

export const apiInterceptorListSchema = z.object({
  items: z.array(apiInterceptorEntrySchema),
});
export type ApiInterceptorList = z.infer<typeof apiInterceptorListSchema>;

// ---------------------------------------------------------------------------
// --- no port over the module manifests -------------------------------------
//
// **Which modules a deployment ships is a composition-root input, not a
// module's port** (D-98.5). `ModuleManifestReadPort` stood here unprovided and
// is deleted: the root builds the resolved registry and passes it *into* the
// lifecycle orchestrator, so a `_lifecycle`-owned port over that value would
// make the orchestrator's own input come out of the orchestrator. `_lifecycle`
// owns what it adds — the dependency graph, the install hooks, the registry
// rows, the operator surface — not the list. The gate could not close either:
// `_lifecycle` is non-deactivatable, and a `providePort`'s one distinguishing
// property over a plain registration is the 503 at the seam.
//
// The four modules that read manifests — `_i18n`, `admin_actions`,
// `admin_roles`, `settings` — take `resolvedModuleRegistry` as a root-supplied
// value and each declares the narrow view it needs. That is the rule this
// settles: **aggregate reads build catalogues; targeted reads are refused.** A
// `get(moduleId)` would let any module read any other module's permissions,
// settings, palette actions and `activation` declaration and branch on them —
// a question with no declared edge, no gate and no ledger row. Presence
// questions go through `effectiveState`; capability questions go through a
// port the neighbour publishes.
// ---------------------------------------------------------------------------
