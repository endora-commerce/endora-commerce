import {
  asClass,
  asFunction,
  asValue,
  Lifetime,
  type BuildResolver,
  type Constructor,
  type DisposableResolver,
  type Resolver,
} from 'awilix';
import type { FastifyInstance } from 'fastify';
import {
  guardSeamReplacementFor,
  isGuardSeamRegistration,
  type GuardSeamRegistration,
  type HookableActionRef,
  type MergeHostImplementation,
  type MergeParticipant,
  type RecordMergeHostType,
} from '@endora-commerce/contracts';
import type { Worker } from 'bullmq';
import type { ModulePlugin } from '../http/server.js';
import type { EventBus } from '../events/bus.js';
import type { ApiInterceptorRegistry } from '../http/interceptors/index.js';
import type { InterceptorRegistration } from '../http/interceptors/types.js';
import type { CommandHookRegistry } from '../commands/hooks/registry.js';
import type { CommandHookEntry } from '../commands/hooks/types.js';
import type { RecordMergeRegistry } from './merge/registry.js';
import type { CommandMiddlewareRegistry } from '../commands/middleware/registry.js';
import type { ErasureGrant, ErasureGrantRegistry } from '../commands/erasure-grant.js';
import type { ErasurePass, ErasurePassHandle, ErasurePassRegistry } from './erasure-pass.js';
import type { BuyerSelfServiceGrant, BuyerSelfServiceGrantRegistry } from '../commands/buyer-self-service-grant.js';
import type { BuyerSelfServiceCallGrantRegistry } from '../commands/buyer-self-service-call-grant.js';
import type { AnyPolicyPointRef, BuyerSelfServiceCallGrant, PolicyPointRef } from '@endora-commerce/contracts';
import type { PolicyRegistry } from './policies/registry.js';
import type { PolicyEvaluator, PolicyParticipantEntry, PolicyPointOptions } from './policies/types.js';
import type { CommandMiddlewareEntry } from '../commands/middleware/types.js';
import type { EntityExtensionLoaderEntry } from './entity-extensions/loaders.js';
import type { EntityExtensionLoaderRegistry } from './entity-extensions/registry.js';
import { slotWritePermissionsOf } from './forms/field-slot-hook.js';
import type { FormRegistry } from './forms/registry.js';
import type { FieldFormatRegistration, FieldSetRegistration } from './forms/types.js';
import {
  defineModuleRoutes,
  defineModuleWorker,
  subscribeForModule,
  type DefineModuleWorkerOptions,
} from './lifecycle/plugin-helpers.js';
import type { KernelContainer, KernelCradle } from './container.js';
import { moduleLogger, type PlatformLogger } from './logging.js';
import { registerPort } from './ports/provide.js';
import {
  DROPPED_CONTRIBUTION_SINK,
  isDeclaredContribution,
} from './contribution-sinks.js';

/**
 * `ModuleContext` — the only kernel surface a module sees (feature 072).
 *
 * A module's backend entry exports one `registerModule(ctx)` and its entity
 * list, and nothing about it appears anywhere else. Every surface it can
 * contribute goes through this object, which means the lifecycle gating of
 * Constitution XVII holds **by construction**: `routes`, `worker` and
 * `subscribe` are wrapped in the `_lifecycle` helpers here, so a module cannot
 * forget to wrap and cannot gate per handler.
 *
 * Modules never import `awilix`; `scripts/check-container-imports.ts` enforces
 * it, so the container stays swappable behind this seam.
 */

/**
 * What `ctx.asClass` / `ctx.asFunction` / `ctx.asValue` produce.
 *
 * These are awilix's own types, re-exported under kernel names so a module
 * spells the container's vocabulary without importing `awilix` — that import is
 * forbidden by a static check (T041), which is what keeps the container
 * swappable behind `ModuleContext`.
 */
export type Registration<T = unknown> = Resolver<T>;

/** The lifetime-selecting builder returned by `ctx.asClass` / `ctx.asFunction`. */
export type RegistrationBuilder<T> = BuildResolver<T> & DisposableResolver<T>;

/**
 * Is this resolver a **root-resolved constant** — awilix's `asValue`?
 *
 * The signature is the pair `{ resolve, isLeakSafe: true }` with no `lifetime`,
 * and both halves are asked for, deliberately. `lifetime === undefined` alone
 * would also match a hand-built resolver object that is *not* leak-safe, whose
 * author meant something by leaving the field off that this function has no way
 * to read; `isLeakSafe` alone would match a future builder that opts out of the
 * leak check while still declaring a lifetime. Only the pair means the thing
 * this predicate is used for in `decorate`: a constant the root registered,
 * whose contract is one object for every resolution.
 */
function isRootResolvedConstant(resolver: Resolver<unknown>): boolean {
  return resolver.lifetime === undefined && resolver.isLeakSafe === true;
}

/**
 * A module's explicit boot phase (FR-021).
 *
 * Registration is lazy: a service nothing resolves is never constructed. Some
 * work genuinely has to run at boot anyway — pushing a descriptor into another
 * module's registry, seeding a system row, validating a cipher key — and it
 * needs to resolve things, which registration may not do. So it is a named
 * phase that runs **after every module has registered**, each hook inside its
 * own `enterSystemScope`, rather than a side effect smuggled into a factory or
 * into route attachment (where a `BACKEND_ROLE=worker` process would never
 * reach it).
 */
export type ModuleBootHook = () => void | Promise<void>;

/**
 * Which module owns which registration name (T042).
 *
 * A name is owned by exactly one module. Two modules registering the same name
 * is not "the later one wins" — it is a platform whose behaviour depends on
 * registration order, and the bug it produces is unfindable because both
 * modules look correct in isolation. Changing another module's registration is
 * `ctx.di.decorate`, which is a different, deliberate act and is not routed
 * through this ledger.
 */
export interface RegistrationOwnership {
  /** @throws {DuplicateRegistrationError} when another module already owns `name`. */
  claim(name: string, moduleId: string): void;
  ownerOf(name: string): string | undefined;
}

/** Two modules registered the same name. Names both, never just the loser. */
export class DuplicateRegistrationError extends Error {
  constructor(
    readonly registrationName: string,
    readonly owner: string,
    readonly claimant: string,
  ) {
    super(
      `[kernel] modules '${owner}' and '${claimant}' both register '${registrationName}'. ` +
        `A registration name is owned by exactly one module — otherwise which ` +
        `implementation the platform runs depends on registration order. One of them ` +
        `owns it and the other resolves it. If '${claimant}' meant to supply an ` +
        `implementation behind a name '${owner}' published, note that rung 3 is the ` +
        `**owner's to publish, not the claimant's to take**: ctx.di.providePort claims the ` +
        `name, and there is no overlay exemption on the claim. A deployment that needs to ` +
        `change what '${owner}' registers has rung 4a instead — wrap it from its own overlay ` +
        `module with ctx.di.decorate('${registrationName}', …), which keeps '${owner}' ` +
        `delegating through it. See docs/docs/architecture/customisation-ladder.md.`,
    );
    this.name = 'DuplicateRegistrationError';
  }
}

/**
 * A module registered over a name a composition root supplies (D-156.6).
 *
 * This is the door beside the one {@link ForeignDecorationError} guards, and it
 * stood open while that one was locked. `registerValues` claims no ownership,
 * and `claim` threw only when a *different module* already owned the name — so for a
 * root-registered name there was no prior owner, the claim succeeded, and
 * awilix's `register` overwrote the entry. Any module could take `commandBus`,
 * become its owner, and thereafter decorate it legally, because
 * `ForeignDecorationError` fires only for a name someone else owns.
 *
 * Refusing the **wrap** while permitting the **replacement** is not a boundary:
 * it reads as one and is not, and D-28 is explicit that replacement must be *a
 * distinct, more explicit act* than decoration. Today it is the less explicit
 * one, which is what this closes.
 *
 * The refused set is derived, never listed (D-100, D-156.5): a name the
 * container already holds that no module claimed is exactly a name a
 * composition root supplied — `registerValues` above the compose call, or
 * `contribute()` in D-45's window. A root that starts or stops supplying a name
 * changes the answer in the same run, and nothing has to be kept true by hand.
 *
 * There is no overlay exemption here, and that is not an oversight. A
 * deployment's way to change what a root-supplied name resolves to is
 * `ctx.di.decorate`, which it may do and which keeps core delegating; taking
 * the name outright severs that, for every consumer at once, with nothing
 * declared and nothing reported.
 */
export class ForeignRegistrationError extends Error {
  constructor(
    readonly registrationName: string,
    readonly moduleId: string,
  ) {
    super(
      `[kernel] module '${moduleId}' cannot register '${registrationName}': a composition ` +
        `root supplies it, so no module owns it. Registering over it replaces what every ` +
        `consumer of that name resolves — for the platform's own names that is the audit ` +
        `path, the transaction boundary, the event bus and the tenant-scoped EntityManager ` +
        `factory — and it does so with nothing declared in any manifest and nothing in the ` +
        `override report. Reach for a seam that exists instead: subscribe to the events the ` +
        `owner emits (ctx.subscribe), run before or after another module's endpoint ` +
        `(ctx.interceptors), or ask the owner to publish a strategy port with a default and ` +
        `register your implementation behind it (ctx.di.providePort, resolved through ` +
        `lazyPort). If this is a per-deployment customisation, write it as an overlay module ` +
        `under backend/src/apps/<deployment>/modules/ and wrap the registration with ` +
        `ctx.di.decorate('${registrationName}', …), which keeps core delegating through it.`,
    );
    this.name = 'ForeignRegistrationError';
  }
}

/** A module resolved something while it was still registering (T043). */
export class EagerResolutionError extends Error {
  constructor(
    readonly moduleId: string,
    readonly registrationName: string,
  ) {
    super(
      `[kernel] module '${moduleId}' resolved '${registrationName}' while registering. ` +
        `Registration declares; it never resolves — at registration time the modules ` +
        `after this one have not registered yet, so an eager resolution silently depends ` +
        `on registration order. Move the resolution into the closure that uses it: a ` +
        `route registrar, a worker processor, a subscriber, or ctx.onBoot().`,
    );
    this.name = 'EagerResolutionError';
  }
}

/**
 * One applied decoration, as the override report lists it (T065).
 *
 * "Who is overriding what" is two questions, so the record answers both: the
 * module that wrote the wrap, and the module that owns the registration being
 * wrapped. A report that answers only the first sends its reader back to grep
 * for the second, which is the state this replaces — a client override was
 * discoverable by noticing a file existed under `apps/<deployment>/`.
 */
export interface DecorationRecord {
  readonly name: string;
  readonly moduleId: string;
  /** The module that registered `name`; `undefined` if a composition root did. */
  readonly owner: string | undefined;
  /** 1-based position in the wrapping chain for this name; innermost first. */
  readonly depth: number;
}

/**
 * Two modules decorate one name and nothing says which wraps which (T064).
 *
 * Decoration order is not a formatting question: `beta(acme(core))` and
 * `acme(beta(core))` are different implementations, and a platform that picks
 * between them by package load order picks by accident. The failure is loud at
 * composition rather than deferred to whichever behaviour shows up in
 * production.
 *
 * A module decorating the same name twice is *not* ambiguous — it wrote both
 * wraps, in the order it wrote them — so this fires only across modules.
 *
 * **The remedy is the one that exists today** (D-156.7, D-156.11 item 2;
 * feature 107 FR-042), and as of feature 107's P3 that is the field. This
 * message sent its reader to `decorationOrder` once before and was corrected,
 * because the field was passed by no composition root and its declared source
 * — `endora.config.ts` — was an F11 artefact that never existed: an author
 * could satisfy the instruction only by editing core's own `composition.ts`,
 * which is the one thing an overlay is built to avoid.
 *
 * Both roots now read it from the deployment's own
 * `backend/src/apps/<deployment>/divergence.ts`, which is a file in the
 * deployment's own tree. That is the coupling `compose.ts`'
 * `decorationOrder` doc block recorded — *"the day a root starts passing this,
 * that message is what has to change with it"* — and this is that change. The
 * old workaround (merge the two wraps into one overlay module) is withdrawn
 * rather than kept beside it: two remedies for one refusal is an author
 * choosing, and the declaration is the one that keeps the two modules apart.
 */
export class AmbiguousDecorationError extends Error {
  constructor(
    readonly registrationName: string,
    readonly modules: readonly string[],
    detail: string,
  ) {
    super(
      `[kernel] modules ${modules.map((m) => `'${m}'`).join(' and ')} both decorate ` +
        `'${registrationName}', and ${detail} Which override wraps which decides what the ` +
        `platform runs, so it cannot be left to the order the modules happen to compose in. ` +
        `Declare it in this deployment's own file — backend/src/apps/<deployment>/` +
        `divergence.ts, the \`decorationOrder\` field, innermost first:\n` +
        `    decorationOrder: { '${registrationName}': [` +
        `${modules.map((m) => `'${m}'`).join(', ')}] }\n` +
        `It is checked, never applied: the composer keeps emitting in its own order and this ` +
        `asserts that order was the intended one, so a declaration that stops matching ` +
        `refuses here rather than silently reordering anything. ` +
        `This is rung 4a — decoration — and it is the most invasive seam short of a fork. ` +
        `If the two wraps genuinely belong to different owners, one of them is asking for a ` +
        `seam rather than a wrap: rung 3, ask that owner to publish a strategy port ` +
        `(ctx.di.providePort) you resolve with lazyPort. See ` +
        `docs/docs/architecture/customisation-ladder.md.`,
    );
    this.name = 'AmbiguousDecorationError';
  }
}

/**
 * A module decorated a registration it does not own (issue #203).
 *
 * `decorate` used to check only that *something* was registered under the name.
 * Both halves of the answer were already in hand at the call site — the
 * decorating module's id, and the owner from the ownership ledger — and the
 * record kept both while comparing neither, so any module could wrap any entry
 * in the container: `commandBus` to observe every audited write,
 * `auditLogService` to change what the audit records, another module's read
 * port to sit between a consumer and its owner with nothing declared anywhere.
 *
 * Refused rather than ledgered. A ledger makes the platform's answer "we will
 * notice", and what is at stake here is not a coupling to drain but the
 * integrity of the audit path.
 *
 * The exemption is the **deployment's own** overlay module, which is a
 * different act: core wrapping core is a coupling nothing declares, while a
 * deployment wrapping core is the sanctioned per-deployment customisation seam
 * (feature 072 replaced file shadowing with it). It is not a claim a module can
 * make about itself — the generated composer sets it from the root the module
 * was discovered under, `backend/src/apps/<deployment>/modules/`.
 *
 * **The exemption is total, and this paragraph is here because the one above it
 * reads as though it were not** (D-156.4, D-156.11 item 3). `overlay` is a
 * per-module boolean and the check below is name-unscoped, so an overlay module
 * may wrap *anything the container holds* — not merely "core", but the
 * root-registered set no module owns: `commandBus`, `auditLogService`,
 * `eventBus`, `emFactory`. Those are precisely the names this error was
 * introduced to defend — `commandBus` to observe every audited write,
 * `auditLogService` to change what the audit records — so the rule as stated
 * and the code as written disagree, and the code is the one that runs.
 *
 * **That is deliberate and it stays, except for the four guard seams.** The exemption covers
 * every owner except two: an installed package ({@link PackageDecorationNotOfferedError}) and the
 * four guard seams a composition root supplies ({@link GuardSeamDecorationError}, since 0.114.0).
 * A deployment owns its instance outright:
 * it edits its own `apps/<deployment>/` tree, it builds the image, and it
 * answers to nobody but itself — so refusing it `commandBus` would defend the
 * audit path against the one party entitled to change it, while a deployment
 * that wanted to could simply do it another way. The defended set is a boundary
 * against *strangers*, and a deployment is not one.
 *
 * This paragraph used to rest part of that argument on a second mechanism — a
 * file under `backend/src/apps/<deployment>/decorations/` that could wrap any
 * registration. That seam is retired: it was wired for one hard-coded name, and
 * D-103 had already made an overlay module's `ctx.di.decorate` do the same job
 * with none of its costs. The argument stands on the sentence above it, which
 * never needed the second mechanism.
 *
 * **D-156.4, narrowed by D-296** (`specs/189-command-middleware/contracts/guard-seam-narrowing.md`).
 * The narrowing covers the four guard seams only — `commandBus`, `auditLogService`, `eventBus`,
 * `emFactory` (`GUARD_SEAM_REGISTRATIONS`) — because command middleware and command hooks give a
 * deployment a declared way to do what wrapping them did. An overlay's decoration of one is
 * refused with {@link GuardSeamDecorationError}; it was deprecated for one release, 0.113.0, and
 * is refused since 0.114.0. Every other root-supplied name (`redis`, `orm`, `requireAdmin`, …)
 * stays decoratable by an overlay exactly as above.
 *
 * **An installed extension package is** (D-156.1–D-156.9). `loadPackageModuleEntries`
 * therefore sets no `overlay` flag, and that is the ruled behaviour rather than
 * a placeholder: if a grant is ever built it is keyed per
 * `(package, registration name)`, read from an artefact the instance owns and
 * the package cannot write, and refused outright for any name whose owner is
 * `undefined`. This flag is not the mechanism — widening it, re-typing it to an
 * origin enum or setting it from a declaration hands a stranger the audit path
 * along with whatever it asked for. Do not narrow the check below to match the
 * older prose; the prose was what was wrong.
 */
export class ForeignDecorationError extends Error {
  constructor(
    readonly registrationName: string,
    readonly moduleId: string,
    /** The registering module, or `undefined` when a composition root registered it. */
    readonly owner: string | undefined,
  ) {
    const owned =
      owner === undefined
        ? `a composition root registers it, so no module owns it`
        : `'${owner}' registers it`;
    super(
      `[kernel] module '${moduleId}' cannot decorate '${registrationName}': ${owned}. ` +
        `That is rung 4a — decoration — and it is not offered to a core module: it ` +
        `rewrites what every consumer of that name resolves, so it is the owner's to do, ` +
        `and reaching into another module's registration is a coupling nothing declares ` +
        `and nothing reports. Drop to the highest rung that works for you, in order:\n` +
        `  rung 3 — ask ${owner === undefined ? 'the composition root' : `'${owner}'`} to ` +
        `publish a strategy port (ctx.di.providePort) and resolve it with ` +
        `lazyPort<T>(ctx, '<name>'), declaring the edge in your manifest;\n` +
        `  rung 2 — if what you need is around an endpoint that module already serves, ` +
        `ctx.interceptors([{ target: '<METHOD> <route>', phase, handler }]);\n` +
        `  rung 1 — if the work is additive and something already happened, ` +
        `ctx.subscribe('<event>', handler).\n` +
        `If this is a per-deployment customisation, rung 4a is yours: write it as an ` +
        `overlay module under backend/src/apps/<deployment>/modules/ — that is the one ` +
        `decoration across owners the platform sanctions. See ` +
        `docs/docs/architecture/customisation-ladder.md.`,
    );
    this.name = 'ForeignDecorationError';
  }
}

/**
 * A deployment's overlay module decorated one of the four guard seams a
 * composition root supplies — `commandBus`, `auditLogService`, `eventBus`,
 * `emFactory` (`GUARD_SEAM_REGISTRATIONS`) — through which Principles XI and
 * XIII are enforced (`specs/189-command-middleware/` FR-052; D-296, narrowing
 * D-156.4; `contracts/guard-seam-narrowing.md` §4).
 *
 * Raised since 0.114.0, after one release of warning (0.113.0's
 * `kernel.decoration.deprecated`), and **before anything is recorded**: no
 * ledger entry, no parked inner resolver, so the container keeps the root's own
 * registration. It is the overlay half of {@link ForeignDecorationError}'s
 * exemption taken back for these four names and no others: an overlay may still
 * wrap another overlay module's registration, a workspace module's, and every
 * other root-supplied name (`redis`, `orm`, …).
 *
 * The message carries the declared replacement from `guardSeamReplacementFor`,
 * which `@endora-commerce/contracts` holds once for this error and the CLI's
 * `deprecated-decoration` finding alike.
 */
export class GuardSeamDecorationError extends Error {
  constructor(
    readonly registrationName: GuardSeamRegistration,
    readonly moduleId: string,
  ) {
    super(
      `[kernel] overlay module '${moduleId}' cannot decorate '${registrationName}': it is a ` +
        `guard seam through which Principles XI and XIII are enforced, and since 0.114.0 ` +
        `(D-296, narrowing D-156.4) no module decorates a guard seam. ` +
        `${guardSeamReplacementFor(registrationName)}. ` +
        `See docs/docs/architecture/customisation-ladder.md.`,
    );
    this.name = 'GuardSeamDecorationError';
  }
}

/**
 * The registration being wrapped belongs to an **installed extension package**
 * (D-176 Q3, ruled by the owner on 2026-08-25).
 *
 * A per-deployment overlay may decorate anything core or another of the
 * deployment's own modules registers — that seam is unchanged and is the whole
 * of feature 072's answer to file shadowing. It may **not** decorate a
 * registration an installed package owns, and until the drain landed it could
 * not: `composition.ts` composes overlays before packages, so the name was not
 * in the container yet and `hasRegistration` refused for a reason that had
 * nothing to do with the wrap. The drain removes that accident, so the refusal
 * has to be stated here or the same change would silently grant the capability
 * the owner declined.
 *
 * **Why it is refused today.** The mechanism that would make it safe does not
 * exist. A package's `exports` map publishes `registerModule`, its entities, its
 * migrations and `./ports`; a container name it registers internally is
 * published by none of them, so a deployment wrapping one is writing against a
 * name the package never offered and can rename in a patch release.
 * `check:port-shape` signal 3 already refuses a *module* resolving an
 * unpublished container name — this is the same violation one level out. And
 * feature 057's `tsc` contract gate does not transfer: there is no
 * `*.interface.ts` here, so the compiler would hold the wrap to a `dist/*.d.ts`
 * that moves under `pnpm update`, authored by someone the deployment does not
 * employ.
 *
 * **Why it does not say "never".** D-106.2 has already committed the platform to
 * third-party modules being first-class in schema; refusing decoration outright
 * would make them second-class in behaviour with forking as the only recourse.
 * The exit the owner named is a package **declaring** which of its registrations
 * are decoratable — `./ports` is the natural home for it, where changing the
 * shape costs a major bump — so the message says *not offered yet* rather than
 * *forbidden*, and names it.
 *
 * **It also answers for a decorator that is not an overlay**, and that rules
 * nothing D-176 left open. A core module or a second package wrapping a
 * package's registration was refused before this error existed
 * ({@link ForeignDecorationError}) and is refused after it; what moves is the
 * reason the author is given, because `ForeignDecorationError`'s remedy is
 * *"write it as an overlay module"* — advice that, for a package owner, leads
 * straight back to this refusal.
 */
export class PackageDecorationNotOfferedError extends Error {
  constructor(
    readonly registrationName: string,
    readonly moduleId: string,
    /** The installed package's module id. */
    readonly owner: string,
  ) {
    super(
      `[kernel] module '${moduleId}' cannot decorate '${registrationName}': '${owner}' is an ` +
        `installed extension package, and wrapping a registration a package owns is not ` +
        `offered yet. A deployment's overlay module may still wrap anything core or its own ` +
        `overlay modules register — that seam is unchanged. What is missing for a package is ` +
        `the declaration: its exports map publishes registerModule, its entities, its ` +
        `migrations and './ports', and a container name it registers internally is published ` +
        `by none of them — so this wrap would be written against a name '${owner}' never ` +
        `offered and may rename in a patch release. The way this opens is for the package to ` +
        `declare which of its registrations are decoratable, './ports' being the natural home ` +
        `for it, where changing the shape costs a major version bump: ask its author for that ` +
        `declaration. Until then, drop to the highest rung that works, in order: ` +
        `rung 3, a strategy port '${owner}' publishes and you resolve with ` +
        `lazyPort<T>(ctx, '<name>'); rung 2, ctx.interceptors around an endpoint it already ` +
        `serves; rung 1, ctx.subscribe on an event it already emits. See ` +
        `docs/docs/architecture/customisation-ladder.md.`,
    );
    this.name = 'PackageDecorationNotOfferedError';
  }
}

/**
 * One decoration, queued while the modules register and applied at the drain
 * (D-176).
 *
 * `apply` is a closure over the deciding module's context — its id, its overlay
 * marking, the container it registered into — so the guards run at the drain
 * with everything they had at the call site. The `moduleId` beside it is what
 * the composer attributes a failure to: the refusal no longer happens inside
 * the decorating module's `registerModule`, so the entry has to carry it or the
 * message loses the one fact an operator needs.
 */
export interface PendingDecoration {
  readonly moduleId: string;
  readonly name: string;
  apply(): void;
}

/**
 * The composition's decoration queue — a **queue**, and the shape is the point.
 *
 * `ctx.di.decorate` enqueues and {@link composeModules} drains after the last
 * module has registered, which is what makes registration order stop deciding
 * whether a decoration is possible at all (D-45's sentence: registration
 * resolves nothing, so its order is meaningless — true of every other seam, and
 * `decorate` was the one that read and rewrote the container without resolving,
 * so the `registering` guard never saw it).
 *
 * Call order is preserved because a queue preserves it. That is not incidental:
 * {@link AmbiguousDecorationError} exempts a module decorating one name twice
 * *because it wrote both wraps in the order it wrote them*, and a `Map` keyed by
 * name would have to reconstruct that order rather than keep it.
 */
export interface DecorationQueue {
  enqueue(pending: PendingDecoration): void;
  readonly pending: readonly PendingDecoration[];
}

export function createDecorationQueue(): DecorationQueue {
  const pending: PendingDecoration[] = [];
  return {
    pending,
    enqueue(entry) {
      pending.push(entry);
    },
  };
}

/**
 * The composition-wide record of decorations, shared by every module context of
 * one composition.
 *
 * It is shared for two reasons and both are defects if it is not. The private
 * name a decoration parks its inner resolver under must be unique **per
 * container**: a per-context counter gives the first decoration of two
 * different modules the same private name, so the second overwrites the first's
 * inner registration with the first's own wrapper and the chain resolves into
 * itself. And the ambiguity check is by definition cross-module, so it cannot
 * live in anything a single module owns.
 */
export interface DecorationLedger {
  /** @throws {AmbiguousDecorationError} when two modules decorate `name` unordered. */
  record(name: string, moduleId: string, owner: string | undefined): DecorationRecord;
  /** A private name for the resolver being wrapped, unique across the container. */
  innerNameFor(name: string): string;
  readonly entries: readonly DecorationRecord[];
}

export function createDecorationLedger(
  decorationOrder: Readonly<Record<string, readonly string[]>> = {},
): DecorationLedger {
  const entries: DecorationRecord[] = [];
  let counter = 0;

  return {
    entries,

    innerNameFor(name) {
      counter += 1;
      return `${name}$undecorated$${counter}`;
    },

    record(name, moduleId, owner) {
      const prior = entries.filter((entry) => entry.name === name);
      const priorModules = [...new Set(prior.map((entry) => entry.moduleId))];

      if (priorModules.some((id) => id !== moduleId)) {
        const applied = [...new Set([...priorModules, moduleId])];
        const declared = decorationOrder[name];

        if (declared === undefined) {
          throw new AmbiguousDecorationError(name, applied, 'no order is declared for it.');
        }

        const missing = applied.filter((id) => !declared.includes(id));
        if (missing.length > 0) {
          throw new AmbiguousDecorationError(
            name,
            applied,
            `the declared order omits ${missing.map((id) => `'${id}'`).join(', ')}.`,
          );
        }

        // A declaration that does not bind is worse than none: it reads as a
        // decision and behaves as a comment.
        for (let i = 1; i < applied.length; i += 1) {
          if (declared.indexOf(applied[i] as string) < declared.indexOf(applied[i - 1] as string)) {
            throw new AmbiguousDecorationError(
              name,
              applied,
              `they compose in the order ${applied.map((id) => `'${id}'`).join(' → ')}, which ` +
                `contradicts the declared ${declared.map((id) => `'${id}'`).join(' → ')}.`,
            );
          }
        }
      }

      const entry: DecorationRecord = {
        name,
        moduleId,
        owner,
        depth: prior.length + 1,
      };
      entries.push(entry);
      return entry;
    },
  };
}

export function createRegistrationOwnership(): RegistrationOwnership {
  const owners = new Map<string, string>();
  return {
    claim(name, moduleId) {
      const owner = owners.get(name);
      if (owner !== undefined && owner !== moduleId) {
        throw new DuplicateRegistrationError(name, owner, moduleId);
      }
      owners.set(name, moduleId);
    },
    ownerOf: (name) => owners.get(name),
  };
}

/** Any hookable-action ref, whatever its data types — the bound `commandHooks` infers each entry's from. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a ref's data types are inferred per entry.
type HookableActionRefAny = HookableActionRef<any, any>;

export interface ModuleContext {
  readonly module: { readonly id: string; readonly version: string };

  readonly di: {
    register(registrations: Record<string, Registration>): void;
    /**
     * Register a name **other modules resolve** — a port (FR-040).
     *
     * The difference from `register` is fail-closed cross-module resolution:
     * resolving a port while this module is not effectively present throws
     * `ModuleDisabledError` (503 `MODULE_DISABLED`, with `Retry-After`) rather
     * than handing a consumer a live service belonging to a module the
     * operator switched off (Constitution XVII).
     *
     * A module's *internal* registrations stay on `register`: gating those
     * would break the one surface that must answer while its module is
     * absent — `ctx.ungatedRoutes`, i.e. the liveness probe.
     */
    providePort<T>(name: string, registration: Registration<T>): void;
    /**
     * Wrap an existing registration (D-28: decoration, never replacement), so a
     * client override keeps delegating to core and core fixes keep flowing
     * through it.
     */
    decorate<T>(name: string, wrap: (inner: T, cradle: KernelCradle) => T): void;
  };

  asClass<T>(ctor: Constructor<T>): RegistrationBuilder<T>;
  /**
   * `C` is the cradle shape **this factory needs**, declared by the module and
   * defaulted to the kernel's. Annotate the parameter and it is inferred:
   *
   * ```ts
   * ctx.asFunction(({ emFactory, blogCacheService }: BlogCradle) => …)
   * ```
   *
   * Widening it to `KernelCradle` would make every dependency `unknown` at the
   * one place where naming the dependency is the point of the exercise.
   */
  asFunction<T, C = KernelCradle>(fn: (cradle: C) => T): RegistrationBuilder<T>;
  asValue<T>(value: T): Registration<T>;

  /**
   * The resolution surface, for **deferred** use only — inside a route
   * registrar, a worker processor, a subscriber or an `onBoot` hook. Reading a
   * name from it while `registerModule` is still running throws
   * {@link EagerResolutionError} (T043).
   *
   * Two things about it are load-bearing:
   *
   *  - **It resolves through the container this module registered into**, and
   *    never through the ambient request scope. That makes what a name resolves
   *    to a property of the composition rather than of where the call happens,
   *    and it is why the module's registrations must be `singleton()` or
   *    `transient()`. Per-request state is read through its own accessor —
   *    `getResolvedChannel()` for the sales channel, `getTenantContext()` for
   *    tenancy — not through this cradle. Resolving `scoped()` registrations
   *    from a module belongs to Phase 5, where the generated composer owns the
   *    whole boot and one container is unambiguously *the* root.
   *  - **`C` is asserted by the caller**, because the container is the runtime
   *    authority and an unknown name throws rather than yielding `undefined`.
   *    Declaring the narrow shape a module needs is the port rule of
   *    `contracts/module-context.md` spelled in types.
   */
  cradle<C extends object = KernelCradle>(): C;

  /** Wrapped in `defineModuleRoutes(module.id, …)` — gating holds at the registration seam. */
  routes(register: (app: FastifyInstance) => Promise<void> | void): void;

  /**
   * Routes registered **outside** the module gate (D-36b). The exemption is
   * narrow and structural: a surface that *reports on the platform* cannot be
   * gated on a part of the platform without becoming circular. `_lifecycle`
   * already registers its presence projection this way by hand
   * (`routes.admin.ts:102-107`); a liveness or readiness probe is the same
   * shape, and the failure it prevents is unrecoverable — a probe answering
   * 503 because its module is off makes the orchestrator restart the
   * container, get 503 again, and repeat, so nothing stays up long enough to
   * serve the surface that would switch the module back on.
   *
   * `reason` is required and non-empty because that is the whole difference
   * between an exemption and a way around the gate: it appears in the code
   * next to the routes it covers, so the next reader can judge it.
   */
  ungatedRoutes(
    reason: string,
    register: (app: FastifyInstance) => Promise<void> | void,
  ): void;

  /**
   * A plugin registered on the **root** Fastify instance, uncapsulated (T078).
   *
   * `ctx.routes` and `ctx.ungatedRoutes` both register into an encapsulated
   * child context, which is right for routes and wrong for a decoration every
   * other module reads: a `decorateRequest` applied inside a child context is
   * invisible to that context's siblings, so `auth` decorating `request.actor`
   * through either of them would leave every other module's guards with no
   * actor to read.
   *
   * The difference from `ungatedRoutes` is not one of degree. That one is about
   * **the gate** — a surface that must answer while its module is off. This one
   * is about **encapsulation** — a contribution that must apply to the whole
   * application. A module can need either without the other.
   *
   * `reason` is required and non-empty: this is the one seam that can affect
   * every module in a deployment, so its justification lives beside it.
   */
  rootPlugin(reason: string, plugin: ModulePlugin): void;

  /** Wrapped in `defineModuleWorker(module.id, …)`. Takes a **constructed** `Worker`. */
  worker<W extends Worker>(worker: W, options?: DefineModuleWorkerOptions): W;

  /**
   * Wrapped in `subscribeForModule(module.id, bus, …)`.
   *
   * The payload is `unknown` because that is what the `EventBus` hands a
   * subscriber: its `Events` map defaults to `Record<string, EventBase>`, so no
   * name-to-payload mapping exists to narrow from. Every subscriber in the tree
   * already takes `(p: unknown)` and parses — see `ksef/plugin.ts`. A typed
   * subscription needs the event catalogue that F3 introduces, not a cast here.
   */
  subscribe(event: string, handler: (payload: unknown) => void | Promise<void>): void;

  /** API interceptors owned by this module; `module` is stamped from `module.id`. */
  interceptors(entries: readonly Omit<InterceptorRegistration, 'module'>[]): void;

  /**
   * Command hooks owned by this module (`specs/176-command-hooks-outbox/`
   * FR-011, `contracts/command-hooks-api.md` §3): code that runs **inside**
   * another module's write, on an action its owner declared hookable.
   *
   * The module id is stamped here, never taken from the entry. Registration
   * resolves nothing — the bus runs the handler later, per Command, and skips it
   * while this module is switched off. Composition validates every entry when
   * it seals the registry: an action nobody declares, a phase the owner does
   * not offer, an owner missing from this module's `dependencies`, or two
   * unordered hook modules on one action all refuse the boot. Calling this
   * after composition throws.
   *
   * ```ts
   * ctx.commandHooks([
   *   { id: 'refuse-unserved-country', on: ORGANIZATION_HOOKABLE_ACTIONS.register,
   *     phase: 'beforeCommit', handler: ({ data }) => { … } },
   * ]);
   * ```
   */
  commandHooks<const T extends readonly HookableActionRefAny[]>(
    entries: { readonly [K in keyof T]: CommandHookEntry<T[K]> },
  ): void;

  /**
   * The record merge (`specs/192-organization-merge/`,
   * `contracts/merge-mechanism.md` §2). Registration only — nothing resolves,
   * and the runner calls the implementation later, per merge, inside the
   * merge's own system scope.
   *
   *  - `host` — the module that declares `merge.hosts` for a record type
   *    registers what the runner calls for that type's own phases;
   *  - `participate` — every module whose manifest declares a
   *    `merge.participates` entry that moves records registers its participant
   *    under the same key. The runner never calls it while this module is off;
   *    its step is deferred and caught up when the module is back (D-299).
   *
   * Composition seals the registry and refuses a registration without a
   * declaration, a declaration without a registration, and a host declared by
   * two modules. In a context built without a registry (one module composed
   * for a unit test) both are no-ops: there is no merge runner to call them.
   */
  readonly merge: {
    host<H extends RecordMergeHostType>(type: H, implementation: MergeHostImplementation<H>): void;
    participate<H extends RecordMergeHostType>(host: H, key: string, participant: MergeParticipant<H>): void;
  };

  /**
   * Command middleware owned by this module (`specs/189-command-middleware/`
   * FR-002, `contracts/command-middleware-api.md` §2): code the Command Bus
   * runs for **every** Command whose action matches the filter the manifest
   * declares — `admit` before the Command does anything, `observe` after its
   * run settled.
   *
   * The module id is stamped here, never taken from the entry. Each entry
   * needs a `commandMiddleware` declaration in the manifest with the same id
   * and phase; composition refuses either without the other, an installed
   * package's `admit`, and two overlapping `admit` modules nothing orders.
   * Registration resolves nothing, the bus skips the middleware while this
   * module is switched off, and calling this after composition throws.
   *
   * ```ts
   * ctx.commandMiddleware([
   *   { id: 'legal-hold', phase: 'admit', admit: (meta) => { … } },
   *   { id: 'timing', phase: 'observe', observe: (outcome, { log }) => { … } },
   * ]);
   * ```
   */
  commandMiddleware(entries: readonly CommandMiddlewareEntry[]): void;

  /**
   * Side-table loaders owned by this module (`specs/187-side-table-extensions/`
   * FR-053, `contracts/extension-attributes-read-ports.md` §2): one bulk loader
   * per host whose side table this module's manifest declares in `extends`.
   * A host read port asked for `include: ['extensions.<this module id>']`
   * calls it once per read with the ids of the records it authorised.
   *
   * The module id is stamped here, never taken from the entry. Registration
   * resolves nothing and reads no presence state; a read skips the loader
   * while this module is switched off. Refused, as `EntityExtensionInvalidError`:
   * a host the manifest does not extend (`loader-without-extension`), a second
   * loader for one host (`duplicate-loader`) and any call after composition
   * (`registration-after-seal`).
   *
   * `adminReads: true` also serves the value on the host's admin
   * `?extensions=<this module id>` read (`specs/193-admin-form-extensions/`
   * FR-015); refused as `loader-and-columns-on-one-host` when this module
   * serves `adminReads` columns on that host too.
   *
   * ```ts
   * ctx.entityExtensionLoaders([
   *   { host: 'organizations.Organization', schema: OrgRefSchema,
   *     load: async (ids, { em }) => { … one `in` query … } },
   * ]);
   * ```
   */
  entityExtensionLoaders(entries: readonly EntityExtensionLoaderEntry<unknown>[]): void;

  /**
   * The writers of this module's own field sets (`specs/193-admin-form-extensions/`
   * FR-041, `contracts/field-rules.md` §2): for each field set the manifest
   * declares in `fieldSets`, every action that writes the entity, with a pure
   * projection from its hook data to the field values. The platform's
   * field-rule check runs first in each writer's `beforeCommit` phase over that
   * projection, so a deployment's tightened rule binds the admin UI, the API,
   * imports, ports and workers alike.
   *
   * The module id is stamped here. Registration resolves nothing. Refused at
   * composition: a field set another module owns (`foreign-field-set-registration`),
   * a writer on an action that is not hookable with `beforeCommit` (unless
   * `ruleCheckOnly`, which in turn must not be hookable), a key outside the
   * set, and a field that accepts a server-enforced kind no writer writes
   * (`accepts-unenforceable`). Calling this after composition throws.
   *
   * `erasures` names the owner's Commands that erase personal data for a
   * legal or retention obligation (D-300.54, constitution 4.7.0 XV). They are
   * never writers, so no narrowed rule refuses them; one also registered as a
   * writer is refused (`erasure-is-writer`), as is one whose action is not the
   * owner's (`erasure-owner-mismatch`) or whose `objectType` is not the one
   * every writer of the set writes (`erasure-object-type-mismatch`).
   *
   * ```ts
   * ctx.fieldSets([
   *   { set: ORGANIZATION_FIELD_SET, writers: [
   *     { on: ORGANIZATION_HOOKABLE_ACTIONS.create, mode: 'create', writes: [...],
   *       project: (data) => ({ before: null, after: … }) },
   *   ] },
   * ]);
   * ```
   */
  fieldSets(entries: readonly FieldSetRegistration[]): void;

  /**
   * The erasure grant of one of this module's own declared erasures
   * (`specs/189-command-middleware/` D-296.12, FR-064): the frozen token the
   * kernel mints per declared erasure action. Close over it in the factory of
   * the erasure Command and set it as `Command.erasure`; the Command Bus runs
   * a declared erasure only with its own grant, and refuses anything else
   * `COMMAND_ERASURE_UNBOUND`. Only a bound erasure, and the Commands it runs
   * as children, pass a catch-all or prefix `admit` (D-296.11).
   *
   * The grant is delivered here and never through the container. Ask for it
   * while registering, in any order relative to `fieldSets`: the composition
   * judges it once every module has registered, and refuses an action that is
   * not a declared erasure, or that another module declared
   * (`ErasureGrantCompositionError`). An erasure is declared by a field set's
   * `erasures` or, when no field set carries it, by the module manifest's
   * `erasureActions` (D-296.13); the grant is the same either way.
   *
   * ```ts
   * const anonymization = ctx.erasureGrant('customer_account.anonymized');
   * // … makeAnonymizeCustomerAccountCommand({ customerAccountId, erasure: anonymization })
   * ```
   */
  erasureGrant(action: string): ErasureGrant;

  /**
   * Register the erasure of anonymised accounts' data as a pass (issue #3915),
   * and get the handle this module's own clock runs it through. While the
   * module is off the platform runs the pass once a day, and nothing else of
   * the module: this is the one exception to "off means absent".
   *
   * Register it while registering, exactly when the manifest declares
   * `keepsPersonalDataWhileOff`; the composition refuses a pass without that
   * declaration, and a named port that is not marked in both manifests'
   * `erasurePorts` (`ErasurePassCompositionError`). On or off, a pass writes
   * only its own module's tables: the platform refuses any other write. An
   * account without a record is left alone unless the pass says otherwise
   * (`erasesAccountsWithoutRecord`).
   *
   * ```ts
   * const erasure = ctx.erasurePass({
   *   id: 'entries',
   *   scopeReason: 'forms: erase the entries of anonymised customer accounts',
   *   hasWork: () => cradle().formsErasureService.hasWork(),
   *   accounts: (page) => cradle().formsErasureService.accounts(page),
   *   erase: (customerAccountId) => cradle().formsErasureService.erase(customerAccountId),
   * });
   * ```
   */
  erasurePass(pass: ErasurePass): ErasurePassHandle;

  /**
   * The buyer-self-service grant of one of this module's own
   * `buyerSelfServiceActions` (`specs/189-command-middleware/` D-296.14,
   * FR-065): the frozen token the kernel mints per action a manifest lists.
   * Close over it in the factory of the buyer's own storefront Command and set
   * it as `Command.buyerSelfService`; the Command Bus honours the claim only
   * with this grant, and refuses anything else — a bare `true` included —
   * `COMMAND_BUYER_SELF_SERVICE_UNBOUND`.
   *
   * The grant is delivered here and never through the container. The actions
   * are the manifests', known before any module registers, so the ask is judged
   * at the call: an action no manifest lists, or that another module's manifest
   * lists, refuses the composition (`BuyerSelfServiceGrantCompositionError`).
   *
   * ```ts
   * const registration = ctx.buyerSelfServiceGrant('organization.register');
   * // … makeRegisterOrganizationCommand({ events, buyerSelfService: registration }, input)
   * ```
   */
  buyerSelfServiceGrant(action: string): BuyerSelfServiceGrant;

  /**
   * The caller grant of one of the owner actions this module's manifest lists
   * in `buyerSelfServiceCalls` (`specs/189-command-middleware/` D-296.15,
   * FR-067): the frozen token the kernel mints per listed call, proving to the
   * owner's port that this module may claim the action as a buyer's own write.
   * Ask once while registering, close over it in the service that calls the
   * port, and pass it as the port's `options.buyerSelfService`.
   *
   * Delivered here and never through the container. Judged at the call: an
   * action the manifest does not list refuses the composition
   * (`BuyerSelfServiceCallGrantCompositionError`, `unlisted`). It is not a
   * `BuyerSelfServiceGrant`; the Command Bus never accepts it on a Command.
   *
   * ```ts
   * const registration = ctx.buyerSelfServiceCallGrant('customer_account.register_standalone');
   * // … accounts.createStandalone(input, { buyerSelfService: registration })
   * ```
   */
  buyerSelfServiceCallGrant(action: string): BuyerSelfServiceCallGrant;

  /**
   * The owner's check of the caller grants for one of this module's own
   * `buyerSelfServiceActions` (`specs/189-command-middleware/` D-296.15,
   * FR-067). A port that offers a `buyerSelfService` option calls it on the
   * option before it builds the Command: it returns for a caller grant this
   * composition minted for the action, and throws
   * `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND` for anything else — a bare
   * `true`, a copy, the owner's own grant, another action's or another
   * composition's grant. Asking is the owner's opt-in; there is no owner-side
   * list. An action this module does not own refuses the composition
   * (`not-owner`). Delivered by closure, never through the container.
   */
  buyerSelfServiceCallCheck(action: string): (claim: unknown) => void;

  /**
   * Server validators of this module's own field formats
   * (`specs/193-admin-form-extensions/` FR-033, `contracts/input-controls.md`
   * §1): the format a control in the manifest's `inputControls` declares, as
   * `<this module id>.<name>`. A control whose format nobody validates refuses
   * the composition (`format-without-validator`); while this module is off,
   * the format is not enforced, as its control is not offered (R-14).
   *
   * ```ts
   * ctx.fieldFormats([{ id: 'acme_erp.nip', validate: (value) => isNip(value) }]);
   * ```
   */
  fieldFormats(entries: readonly FieldFormatRegistration[]): void;

  /**
   * Bind a policy point this module owns (`specs/188-policy-points/` FR-001,
   * `contracts/policy-points-api.md` §2): the ref it publishes in
   * `@endora-commerce/contracts`, listed in its manifest's `policyPoints`, with
   * its default participant and, optionally, its invariants over the decision.
   *
   * Returns the evaluator the module calls — from a route, a subscriber, a
   * worker or a boot hook, under a tenant context. Registration resolves
   * nothing, and an evaluation before the composition sealed refuses.
   * Composition refuses a point missing from the manifest, a point bound twice
   * or declared by two modules, and a declared point never bound.
   *
   * ```ts
   * const moderation = ctx.policyPoint(ORGANIZATION_POLICY_POINTS.moderation, {
   *   default: async (input) => ({ verdict: 'hold', reasonCode: 'mode_manual' }),
   * });
   * ```
   */
  policyPoint<I, V, D>(ref: PolicyPointRef<I, V, D>, options: PolicyPointOptions<I, V, D>): PolicyEvaluator<I, D>;

  /**
   * Participants this module contributes to other modules' policy points
   * (FR-003): each decides from the input and this module's own data, and
   * never writes — `CommandBus.run` and `EventBus.emit` refuse inside it.
   *
   * The module id is stamped here. Each entry needs a `policyContributions`
   * declaration in the manifest with the same point and id; composition
   * refuses either without the other. An installed third-party package takes
   * part only in a point the deployment grants it in `divergence.ts`
   * (`policyParticipantGrants`). Calling this after composition throws.
   *
   * ```ts
   * ctx.policyParticipants([
   *   { id: 'registry-confirmed', point: ORGANIZATION_POLICY_POINTS.moderation,
   *     decide: (input) => ({ verdict: 'hold', reasonCode: 'registry_not_confirmed' }) },
   * ]);
   * ```
   */
  policyParticipants<const T extends readonly AnyPolicyPointRef[]>(
    entries: { readonly [K in keyof T]: PolicyParticipantEntry<T[K]> },
  ): void;

  /**
   * The explicit boot phase (FR-021). Runs once every module has registered,
   * inside `enterSystemScope('boot: <module id>')`, so it may resolve.
   *
   * This is the only lifecycle hook a `ModuleContext` carries, and it runs on
   * every boot of every process, including `BACKEND_ROLE=worker`. Install-time
   * work belongs to the **other** lifecycle: a module that needs it exports
   * `installHook` / `uninstallHook` from its `manifest.ts`, which the composer
   * generator wires into the generated manifest index and the lifecycle
   * orchestrator runs. There is deliberately no container-side equivalent
   * (D-46) — `module:install` runs in a process that composes nothing, so a
   * hook collected by the composition sink would never fire.
   */
  onBoot(hook: ModuleBootHook): void;

  /**
   * The platform's logger, bound to this module (issue #269).
   *
   * Every line it writes carries `module: '<this module's id>'`, and carries
   * `reqId` when it is written during a request — neither of which the author
   * names. The destination is whatever the composition root passed, which for
   * every root that builds a server is the application's own pino instance from
   * the moment `buildServer` returns; see `kernel/logging.ts` for what a line
   * emitted before that, or from a process that builds no server, reaches.
   *
   * It is safe to keep: four modules hand it to a service that holds it for the
   * life of the process, and both the destination and the request correlation
   * are read per line rather than captured.
   */
  readonly log: PlatformLogger;
}

/**
 * What one module contributed. The composer owns the sink and decides when to
 * attach the plugins, so `registerModule` stays a pure declaration.
 */
export interface ModuleRegistrationSink {
  readonly plugins: ModulePlugin[];
  /**
   * Plugins a composition root registers on the **root** Fastify instance,
   * uncapsulated (T078). Kept apart from `plugins` because a root places them
   * at a different point: a module's routes go with its own surface, a root
   * plugin goes where the whole application needs decorating.
   */
  readonly rootPlugins: ModulePlugin[];
  readonly workers: Worker[];
  readonly unsubscribes: Array<() => void>;
  readonly bootHooks: ModuleBootHook[];
}

export function createModuleRegistrationSink(): ModuleRegistrationSink {
  return {
    plugins: [],
    rootPlugins: [],
    workers: [],
    unsubscribes: [],
    bootHooks: [],
  };
}

export interface ModuleContextOptions {
  readonly module: { readonly id: string; readonly version: string };
  readonly container: KernelContainer;
  readonly eventBus: EventBus;
  readonly sink: ModuleRegistrationSink;
  readonly log: PlatformLogger;
  /** Absent in composition roots that mount no interceptor surface (unit tests). */
  readonly interceptorRegistry?: ApiInterceptorRegistry;
  /**
   * The composition's **live** worker list (issue #2408). `ctx.worker` pushes
   * into it as well as into `sink.workers`, because the composer copies a
   * module's sink as soon as `registerModule` returns, and a worker attached
   * later — inside a `ctx.routes` plugin — would be missing from that copy.
   * The composition drains this list at shutdown. Absent in a context built by
   * hand for one module.
   */
  readonly compositionWorkers?: Worker[];
  /**
   * The composition's command-hook registry (176 P2). Absent in a composition
   * root that wires no hooks into its Command Bus (unit tests); `commandHooks`
   * then refuses, as `interceptors` does without a registry.
   */
  readonly commandHookRegistry?: CommandHookRegistry;
  /**
   * The composition's record-merge registry (`specs/192-organization-merge/`).
   * Absent in a context built by hand for one module; `ctx.merge` is then a
   * no-op, because there is no runner to call what it would register.
   */
  readonly mergeRegistry?: RecordMergeRegistry;
  /**
   * The composition's command-middleware registry (189 P1). Absent in a root
   * that wires no middleware into its Command Bus; `commandMiddleware` then
   * refuses.
   */
  readonly commandMiddlewareRegistry?: CommandMiddlewareRegistry;
  /**
   * The composition's side-table loader registry (187 B1). Absent in a root
   * that serves no extension includes; `entityExtensionLoaders` then refuses.
   */
  readonly entityExtensionLoaderRegistry?: EntityExtensionLoaderRegistry;
  /**
   * The composition's form registry (`specs/193-admin-form-extensions/` WP-B).
   * Absent in a root that composes no form extensions; `fieldSets` and
   * `fieldFormats` then refuse.
   */
  readonly formRegistry?: FormRegistry;
  /**
   * The composition's erasure-grant registry (`specs/189-command-middleware/`
   * D-296.12). `composeModules` always passes one; absent in a context built by
   * hand, where `erasureGrant` then refuses.
   */
  readonly erasureGrantRegistry?: ErasureGrantRegistry;
  /**
   * The composition's erasure passes (issue #3915). `composeModules` always
   * passes them; absent in a context built by hand, where `erasurePass` refuses.
   */
  readonly erasurePassRegistry?: ErasurePassRegistry;
  /**
   * The composition's buyer-self-service grant registry
   * (`specs/189-command-middleware/` D-296.14). `composeModules` always passes
   * one, sealed before the first module registers; absent in a context built
   * by hand, where `buyerSelfServiceGrant` then refuses.
   */
  readonly buyerSelfServiceGrantRegistry?: BuyerSelfServiceGrantRegistry;
  /**
   * The composition's buyer-self-service call grant registry
   * (`specs/189-command-middleware/` D-296.15). `composeModules` always passes
   * one, sealed before the first module registers; absent in a context built
   * by hand, where `buyerSelfServiceCallGrant` and `buyerSelfServiceCallCheck`
   * then refuse.
   */
  readonly buyerSelfServiceCallGrantRegistry?: BuyerSelfServiceCallGrantRegistry;
  /**
   * The composition's policy registry (`specs/188-policy-points/`). Absent in a
   * root that composes no policy points; `policyPoint` and
   * `policyParticipants` then refuse.
   */
  readonly policyRegistry?: PolicyRegistry;
  /**
   * Shared across every module of one composition, so a name registered twice
   * is caught naming both modules (T042). Absent for a hand-built context — a
   * single module cannot collide with itself.
   */
  readonly ownership?: RegistrationOwnership;
  /**
   * Shared across every module of one composition, so the private name a
   * decoration parks its inner resolver under is unique per container and the
   * cross-module ambiguity check can see every decoration (T064/T065). Absent
   * for a hand-built context — one module's decorations are ordered by the
   * order it wrote them.
   */
  readonly decorations?: DecorationLedger;
  /**
   * Whether `registerModule` is still running for this composition. While it
   * is, `ctx.cradle()` refuses to resolve (T043). Defaults to "no", so a
   * context built by hand in a unit test resolves freely.
   */
  readonly isRegistering?: () => boolean;
  /**
   * This module belongs to the active **deployment**, not to core — it was
   * discovered under `backend/src/apps/<deployment>/modules/` (issue #203).
   *
   * The one thing it buys is the exemption from the ownership rule on
   * `ctx.di.decorate`: a deployment may wrap a core registration, because that
   * is the customisation seam feature 072 put in place of file shadowing. It
   * is set by the generated composer from the module's location, never by the
   * module, so core cannot assert it.
   */
  readonly overlay?: boolean;
  /**
   * Where `ctx.di.decorate` puts its wraps until the registration pass is over
   * (D-176). Passed by {@link composeModules}, which owns the drain.
   *
   * Absent for a hand-built context and for the post-registration context
   * `contextFor` returns, and in both cases a decoration applies **at the
   * call**, which is what it has always done: neither has a drain behind it, so
   * queueing there would be a wrap nobody ever applies.
   */
  readonly decorationQueue?: DecorationQueue;
  /**
   * The module ids this composition took from **installed extension packages**
   * (D-176 Q3).
   *
   * It answers one question — is the *owner* of the name being decorated a
   * stranger's package — and it is passed by the composer from the entries it
   * was handed, so a package cannot put itself in or out of it. It is
   * deliberately not the `overlay` flag re-typed to an origin (D-156.4): that
   * flag *grants*, this set *refuses*, and merging the two is how a grant
   * mechanism acquires a member nobody meant to add.
   */
  readonly installedPackageModuleIds?: ReadonlySet<string>;
}

export function createModuleContext(options: ModuleContextOptions): ModuleContext {
  const {
    module,
    container,
    eventBus,
    sink,
    log,
    interceptorRegistry,
    commandHookRegistry,
    commandMiddlewareRegistry,
    entityExtensionLoaderRegistry,
    formRegistry,
    ownership,
  } = options;
  const isRegistering = options.isRegistering ?? ((): boolean => false);
  const isDeploymentOverlay = options.overlay === true;
  const decorationQueue = options.decorationQueue;
  const installedPackageModuleIds = options.installedPackageModuleIds ?? new Set<string>();
  /**
   * Every name **this context** registered (issue #203).
   *
   * The ownership ledger is the composition's record and the authority
   * wherever there is one, but a context built by hand carries none — and
   * "no ledger" must not read as "no owner to compare", which would make the
   * decoration rule off by construction for exactly the contexts a test
   * builds. This answers the same question locally, and it cannot drift from
   * the ledger: with a ledger present, every name in here is already claimed
   * in it, so the fallback is unreachable.
   */
  const ownRegistrations = new Set<string>();
  const decorations = options.decorations ?? createDecorationLedger();

  /**
   * Who owns `name` right now, as `decorate` has always asked it.
   *
   * `undefined` has two readings and only one of them is a hole: the name is
   * not in the container at all (nobody owns it, and registering it is the
   * ordinary case), or the container holds it and no module claimed it — which
   * happens exactly when a composition root registered it. The callers below
   * discriminate; this function does not, because the two questions share this
   * one answer and duplicating it is how they would drift.
   */
  const ownerOf = (name: string): string | undefined =>
    ownership?.ownerOf(name) ?? (ownRegistrations.has(name) ? module.id : undefined);

  /**
   * The registration half of the ownership rule (D-156.6).
   *
   * Three outcomes, and the order is the point:
   *
   *  - another **module** owns the name — untouched, `claim` still throws
   *    `DuplicateRegistrationError`, which names both modules and tells the
   *    loser to decorate. That error can say things this one cannot;
   *  - a composition **root** supplies it — refused here, because there is no
   *    owner to ask for a seam and the names in that set are the platform's own;
   *  - nobody holds it — the ordinary case, and the one every registration in a
   *    bare-core composition takes: all 291 of them, against 17 root-supplied
   *    names, with an empty intersection measured in both roots.
   *
   * Asked before anything is claimed or written, so a refused batch leaves the
   * container and the ownership ledger exactly as they were.
   */
  const assertRegistrable = (name: string): void => {
    if (ownerOf(name) === undefined && container.hasRegistration(name)) {
      throw new ForeignRegistrationError(name, module.id);
    }
  };

  /**
   * One proxy per context, over this module's own container. It is stable
   * across calls so a module that captures `ctx.cradle()` during registration
   * still hits the phase guard when it later reads a name off the captured
   * object.
   */
  const cradleProxy = new Proxy(Object.create(null) as Record<string, unknown>, {
    get(_target, property): unknown {
      // A symbol here is the runtime probing the object (`Symbol.toPrimitive`,
      // `then` on an accidental await); no registration can carry that name.
      if (typeof property === 'symbol') return undefined;
      if (isRegistering()) throw new EagerResolutionError(module.id, property);
      // **A contribution to a registry that was never registered is dropped**
      // (owner ruling, 2026-09-12; feature 117, A4). Asked here, at the
      // container resolution, because this is where the throw comes from and
      // because it is the only layer that needs no cooperation from the module:
      // a contributor pushes without knowing whether the registry exists in
      // this composition, which is the whole of the ruling.
      //
      // The conjunction is what keeps it from being "an unregistered name
      // resolves to something": this module's **own** manifest must declare
      // this exact name as `contributes-to`, and nothing in this composition
      // may register it. A name nobody registers anywhere is still
      // `check:port-dependencies`' `unowned-name` and still fails the build.
      // See `contribution-sinks.ts` for the full reasoning and its bound.
      if (
        isDeclaredContribution(module.id, property) &&
        !container.hasRegistration(property)
      ) {
        return DROPPED_CONTRIBUTION_SINK;
      }
      return container.cradle[property];
    },
    has(_target, property): boolean {
      return typeof property === 'string' && container.hasRegistration(property);
    },
  });

  return {
    module,

    di: {
      register(registrations) {
        // Two passes: every name is checked before any is claimed, so a batch
        // holding one refused name registers none of the others.
        for (const name of Object.keys(registrations)) assertRegistrable(name);
        for (const name of Object.keys(registrations)) {
          ownership?.claim(name, module.id);
          ownRegistrations.add(name);
        }
        container.register(registrations);
      },

      providePort(name, registration) {
        // The same claim, so the same guard: a port registration that skipped
        // it would be the side door beside the side door.
        assertRegistrable(name);
        ownership?.claim(name, module.id);
        ownRegistrations.add(name);
        registerPort(container, module.id, name, registration);
      },

      /**
       * **Enqueued here, applied at the drain** (D-176).
       *
       * This used to write the container while the registration pass was still
       * running, and that made array order decide whether a decoration was
       * possible at all: `composition.ts` passes overlays before packages, so a
       * deployment's overlay wrapping an installed package's registration was
       * refused because the name was not there *yet* — measured as T053(c)
       * (!967). D-45 says registration order is meaningless because registration
       * resolves nothing, which is true of every other seam and was not true of
       * this one: `decorate` read and rewrote the container **without**
       * resolving, so the `registering` guard never saw it.
       *
       * `AmbiguousDecorationError` in this same file already states the
       * principle — *"it cannot be left to the order the modules happen to
       * compose in"* — and the drain applies it here. One registration pass,
       * then one drain: no sort, no dependency graph, and `hasRegistration`
       * keeps its real job, which after the drain is the only thing it can
       * mean — a decoration of a name nothing in the composition ever
       * registers.
       *
       * A context with no queue (hand-built, or the post-registration one
       * `contextFor` returns) applies at the call, exactly as before: there is
       * no drain behind either, so queueing would be a wrap nobody applies.
       */
      decorate<T>(name: string, wrap: (inner: T, cradle: KernelCradle) => T): void {
        const apply = (): void => {
          if (!container.hasRegistration(name)) {
            throw new Error(
              `[kernel] module '${module.id}' cannot decorate '${name}': nothing is registered ` +
                `under that name, by any module in this composition. Decoration wraps an ` +
                `existing registration and is applied after every module has registered, so ` +
                `this is not a question of order — check the spelling of the name, and that ` +
                `the module that owns it is composed at all.`,
            );
          }
          // Whose registration is this? Asked before anything is written, for
          // the same reason the ambiguity check is: a refused decoration must
          // leave the container as it was rather than half-wrapped.
          //
          // An owner of `undefined` means nobody claimed the name — a
          // composition root registered it (`commandBus`, `auditLogService`,
          // `redis`) — and for a module that is refused like any other foreign
          // registration. Reading "unowned" as "fair game" would leave the
          // highest-value targets in the platform the only undefended ones.
          //
          // `isDeploymentOverlay` is exempt from **both** halves, not just the
          // core-owned one, and the condition says so by being name-unscoped: a
          // deployment's overlay module may wrap a root-supplied name too. That is
          // the ruled behaviour (D-156.4, narrowed by D-296) — a deployment owns
          // its instance and is not the stranger this guard defends against — and
          // it is why the flag is never the mechanism by which an installed
          // *package* would be granted decoration. The narrowing covers the four
          // guard seams only (`GUARD_SEAM_REGISTRATIONS`): an overlay's wrap of one
          // is refused with `GuardSeamDecorationError` (step 4 below). See
          // `ForeignDecorationError`'s doc block; it is written out there rather
          // than here because the older prose said otherwise and the next
          // reader's instinct is to "fix" this line.
          const owner = ownerOf(name);
          if (owner !== module.id) {
            // D-176 Q3, and it is asked **before** the overlay exemption
            // because that exemption is exactly what it narrows: an installed
            // package's registration is the one thing a deployment may not
            // wrap. For every other decorator the answer was already "no" and
            // stays "no" — only the reason improves, since
            // `ForeignDecorationError` would send its reader to write an
            // overlay module, which lands back here.
            if (owner !== undefined && installedPackageModuleIds.has(owner)) {
              throw new PackageDecorationNotOfferedError(name, module.id, owner);
            }
            if (!isDeploymentOverlay) {
              throw new ForeignDecorationError(name, module.id, owner);
            }
          }
          // Step 4 of `guard-seam-narrowing.md` §1 (189 FR-052; D-296, narrowing
          // D-156.4). Reached only by an overlay or by the owner itself, and the
          // owner half is what makes it "a root's guard seam" rather than "a
          // string". Thrown before anything is recorded, so a refused wrap
          // leaves the container and the ledger as they were.
          if (isDeploymentOverlay && owner === undefined && isGuardSeamRegistration(name)) {
            throw new GuardSeamDecorationError(name, module.id);
          }
          decorations.record(name, module.id, owner);
          const inner = container.getRegistration(name) as Resolver<T>;
          // Re-registering the previous resolver under a private name keeps the
          // inner instance resolving through the SAME container or scope, so its
          // lifetime is preserved and a chain of decorations composes cleanly.
          // The name comes from the composition-wide ledger: a per-context
          // counter would hand two modules' first decorations the same private
          // name, and the second would overwrite the first's inner registration
          // with the first's own wrapper — a chain that resolves into itself.
          const innerName = decorations.innerNameFor(name);
          container.register({ [innerName]: inner });
          container.register({
            // Preserve the inner registration's lifetime, so decorating does
            // not silently turn a singleton into a per-resolution instance.
            //
            // An `asValue` resolver carries no `lifetime`, and reading that
            // field alone is what used to kill the boot: `asValue` is the
            // **pair** `{ resolve, isLeakSafe: true }`, and `isLeakSafe` is
            // what `throwIfLifetimeLeakage` short-circuits on. A wrapper
            // registered TRANSIENT drops the partner and asserts the one
            // lifetime the pair never meant, so the first SINGLETON ancestor to
            // resolve the name raised `AwilixResolutionError: … has a shorter
            // lifetime than its ancestor` — measured on `commandBus` behind
            // `catalog`, which is a name D-156.4 sanctioned a deployment overlay
            // wrapping by name (refused since 0.114.0, D-296) (`specs/124-instance-customisation-gap/` FR-003).
            //
            // The pair means "root-resolved constant", which is SINGLETON: two
            // resolutions give the same object, which is the whole contract of
            // the name being wrapped, and a singleton is never a lifetime leak,
            // so the strict check passes by construction rather than by being
            // switched off. Every other inner keeps exactly what it had, and a
            // wrap reaching for a genuinely scoped registration still throws.
            [name]: isRootResolvedConstant(inner)
              ? asFunction((cradle: KernelCradle) =>
                  wrap(cradle[innerName] as T, cradle),
                ).singleton()
              : asFunction((cradle: KernelCradle) =>
                  wrap(cradle[innerName] as T, cradle),
                ).setLifetime(inner.lifetime ?? Lifetime.TRANSIENT),
          });
        };

        if (decorationQueue === undefined) {
          apply();
          return;
        }
        decorationQueue.enqueue({ moduleId: module.id, name, apply });
      },
    },

    asClass: <T,>(ctor: Constructor<T>): RegistrationBuilder<T> => asClass(ctor),
    asFunction: <T, C = KernelCradle>(fn: (cradle: C) => T): RegistrationBuilder<T> =>
      asFunction(fn as (...args: unknown[]) => T),
    asValue: <T,>(value: T): Registration<T> => asValue(value) as Registration<T>,

    cradle: <C extends object = KernelCradle,>(): C => cradleProxy as C,

    routes(register) {
      sink.plugins.push(defineModuleRoutes(module.id, register));
    },

    ungatedRoutes(reason, register) {
      if (reason.trim().length === 0) {
        throw new Error(
          `[kernel] module '${module.id}' registered ungated routes without a reason. ` +
            `Gating is the default; the exemption exists for surfaces that report on the ` +
            `platform itself (liveness and readiness probes, module presence), which cannot ` +
            `be gated on a part of the platform without becoming circular. State which one ` +
            `this is, or use ctx.routes().`,
        );
      }
      // The same encapsulated child context `defineModuleRoutes` uses, minus
      // the `onRequest` gate — so the only difference between the two seams is
      // the one this exemption is about.
      sink.plugins.push(async (app: FastifyInstance) => {
        await app.register(async (scoped) => {
          await register(scoped);
        });
      });
    },

    rootPlugin(reason, plugin) {
      if (reason.trim().length === 0) {
        throw new Error(
          `[kernel] module '${module.id}' registered a root plugin without a reason. ` +
            `This is the one seam that reaches every other module, so it states what it ` +
            `decorates and why that cannot live inside the module's own context.`,
        );
      }
      sink.rootPlugins.push(plugin);
    },

    worker(worker, workerOptions) {
      const registered = defineModuleWorker(module.id, worker, workerOptions);
      sink.workers.push(registered);
      options.compositionWorkers?.push(registered);
      return registered;
    },

    subscribe(event, handler) {
      sink.unsubscribes.push(subscribeForModule(module.id, eventBus, event, handler));
    },

    interceptors(entries) {
      if (!interceptorRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' registered an API interceptor, but this composition ` +
            `root mounts no interceptor registry.`,
        );
      }
      for (const entry of entries) {
        interceptorRegistry.register({ ...entry, module: module.id } as InterceptorRegistration);
      }
    },

    commandHooks(entries) {
      if (!commandHookRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' registered a command hook, but this composition root ` +
            `mounts no command-hook registry.`,
        );
      }
      // Rebuilt rather than spread, so nothing an entry carries besides the four
      // fields — a `moduleId` in particular — reaches the registry. The one
      // exception is the slot projection `fieldSlotHook` stamps on a
      // `beforeCommit` entry (issue #2080), which the form registry's seal
      // judges.
      commandHookRegistry.register(
        module.id,
        (entries as readonly CommandHookEntry[]).map(
          (entry) =>
            ({
              id: entry.id,
              on: entry.on,
              phase: entry.phase,
              handler: entry.handler,
              ...(entry.phase === 'beforeCommit' && entry.slotProjection !== undefined ? { slotProjection: entry.slotProjection } : {}),
            }) as CommandHookEntry,
        ),
      );
      // Issue #2099 (D-300.91): a `fieldSlotHook`'s `writePermissions`, which
      // the rebuild above drops, go to the form registry — judged at the seal,
      // served to the admin as `slotPermissions`. A slot hook naming none is
      // forwarded too, as `{}`, so the seal sees every action a key's module
      // covers. Without a form registry no form is served, so there is nothing
      // to tell — but a guarded key could then be asked of nobody (issue #2202).
      for (const entry of entries as readonly CommandHookEntry[]) {
        const writePermissions = slotWritePermissionsOf(entry);
        if (!formRegistry && writePermissions !== undefined && Object.keys(writePermissions).length > 0) {
          throw new Error(
            `[kernel] module '${module.id}' registered fieldSlotHook '${entry.id}' with writePermissions, but this composition root mounts no form registry to ask them of.`,
          );
        }
        if (writePermissions !== undefined && formRegistry) {
          formRegistry.registerSlotWritePermissions(module.id, [entry.on.action], writePermissions);
        }
      }
    },

    merge: {
      host(type, implementation) {
        if (implementation.host !== type) {
          throw new Error(
            `[kernel] module '${module.id}' registers merge host '${type}' with an implementation for ` +
              `'${implementation.host}'.`,
          );
        }
        options.mergeRegistry?.registerHost(module.id, implementation as MergeHostImplementation);
      },
      participate(host, key, participant) {
        options.mergeRegistry?.registerParticipant(module.id, host, key, participant);
      },
    },

    commandMiddleware(entries) {
      if (!commandMiddlewareRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' registered command middleware, but this composition root ` +
            `mounts no command-middleware registry.`,
        );
      }
      // Rebuilt rather than spread, so nothing an entry carries besides its
      // three fields — a `moduleId` in particular — reaches the registry.
      commandMiddlewareRegistry.register(
        module.id,
        entries.map((entry): CommandMiddlewareEntry =>
          entry.phase === 'admit'
            ? { id: entry.id, phase: 'admit', admit: entry.admit }
            : { id: entry.id, phase: 'observe', observe: entry.observe },
        ),
      );
    },

    entityExtensionLoaders(entries) {
      if (!entityExtensionLoaderRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' registered a side-table loader, but this composition root ` +
            `mounts no entity-extension loader registry.`,
        );
      }
      // Rebuilt rather than spread, so nothing an entry carries besides its
      // declared fields — a `moduleId` in particular — reaches the registry.
      entityExtensionLoaderRegistry.register(
        module.id,
        entries.map((entry) => ({
          host: entry.host,
          schema: entry.schema,
          load: entry.load,
          ...(entry.adminReads === undefined ? {} : { adminReads: entry.adminReads }),
          ...(entry.readPermission === undefined ? {} : { readPermission: entry.readPermission }),
        })),
      );
    },

    fieldSets(entries) {
      if (!formRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' registered a field set, but this composition root mounts no form registry.`,
        );
      }
      // Rebuilt rather than spread, so nothing an entry carries besides its
      // declared fields reaches the registry.
      formRegistry.registerFieldSets(
        module.id,
        entries.map((entry) => ({
          set: entry.set,
          writers: entry.writers,
          ...(entry.erasures === undefined ? {} : { erasures: entry.erasures }),
        })),
      );
    },

    erasureGrant(action) {
      if (!options.erasureGrantRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' asked for the erasure grant of '${action}', but this composition root ` +
            'mounts no erasure-grant registry.',
        );
      }
      // The module id is stamped here, never taken from the caller.
      return options.erasureGrantRegistry.grant(module.id, action);
    },

    erasurePass(pass) {
      if (!options.erasurePassRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' registered the erasure pass '${pass.id}', but this context has no erasure-pass registry.`,
        );
      }
      return options.erasurePassRegistry.register(module.id, pass, moduleLogger(module.id, log));
    },

    buyerSelfServiceGrant(action) {
      if (!options.buyerSelfServiceGrantRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' asked for the buyer-self-service grant of '${action}', but this composition ` +
            'root mounts no buyer-self-service grant registry.',
        );
      }
      // The module id is stamped here, never taken from the caller.
      return options.buyerSelfServiceGrantRegistry.grant(module.id, action);
    },

    buyerSelfServiceCallGrant(action) {
      if (!options.buyerSelfServiceCallGrantRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' asked for the buyer-self-service call grant of '${action}', but this composition ` +
            'root mounts no buyer-self-service call grant registry.',
        );
      }
      // The module id is stamped here, never taken from the caller.
      return options.buyerSelfServiceCallGrantRegistry.grant(module.id, action);
    },

    buyerSelfServiceCallCheck(action) {
      if (!options.buyerSelfServiceCallGrantRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' asked for the buyer-self-service call check of '${action}', but this composition ` +
            'root mounts no buyer-self-service call grant registry.',
        );
      }
      return options.buyerSelfServiceCallGrantRegistry.check(module.id, action);
    },

    fieldFormats(entries) {
      if (!formRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' registered a field format, but this composition root mounts no form registry.`,
        );
      }
      formRegistry.registerFormats(
        module.id,
        entries.map((entry) => ({ id: entry.id, validate: entry.validate })),
      );
    },

    policyPoint(ref, pointOptions) {
      if (!options.policyRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' bound policy point '${ref.id}', but this composition root mounts no policy registry.`,
        );
      }
      // Rebuilt rather than spread, so nothing but the two declared members reaches the registry.
      return options.policyRegistry.definePoint(
        module.id,
        ref,
        {
          default: pointOptions.default,
          ...(pointOptions.validate === undefined ? {} : { validate: pointOptions.validate }),
        },
        moduleLogger(module.id, log),
      );
    },

    policyParticipants(entries) {
      if (!options.policyRegistry) {
        throw new Error(
          `[kernel] module '${module.id}' registered a policy participant, but this composition root mounts no policy registry.`,
        );
      }
      // Rebuilt rather than spread, so nothing an entry carries besides its
      // three fields — a `moduleId` in particular — reaches the registry.
      options.policyRegistry.registerParticipants(
        module.id,
        (entries as readonly PolicyParticipantEntry[]).map(
          (entry) => ({ id: entry.id, point: entry.point, decide: entry.decide }) as PolicyParticipantEntry,
        ),
        moduleLogger(module.id, log),
      );
    },

    onBoot(hook) {
      sink.bootHooks.push(hook);
    },

    // Issue #269 — attribution and request correlation are applied here, over
    // whatever destination the root passed, so they hold for every root and for
    // a context built by hand in a test. The composer's own lines (the
    // decoration report) are the composition's, not a module's, and go to the
    // unwrapped `log`.
    log: moduleLogger(module.id, log),
  };
}
