# Composition — a module's `backend.ts`

**Open this before composing a module** — registering its services, publishing or resolving a
port, declaring a lifecycle edge, wiring routes/workers/subscribers, or writing an install
hook — and before sharing code between a module's backend and admin layers (§ *Backend, admin
and the neutral layers*). One of the bodies `AGENTS.md` routes to; it is the single home for these rules, so never
restate them in `AGENTS.md` or in a tool-specific pointer file.

**A module is composed by the kernel container, not by a composition root.** Every core
module exports `registerModule(ctx: ModuleContext): void` from `packages/modules/<id>/src/backend/index.ts`;
`backend/src/composition.ts` and `backend/test/test-server.ts` compose that list and pass
deployment inputs, nothing more. Never construct a module's services in either root, and
never add a "module options" object for something the module can read itself.

1. **Own services** — `ctx.di.register({ name: ctx.asFunction(…).singleton() })`. The key is
   claimed: a second writer gets `DuplicateRegistrationError`.
2. **Ports you own** — `ctx.di.providePort('<name>', …)` for anything another module resolves.
   It wraps the registration in a transient gate on the module's effective state, so a caller
   gets the 503 `MODULE_DISABLED` envelope instead of a half-executed operation (Principle XVII).
2a. **A write port is the port of its aggregate, never the port of a request** (ruling D-293.1,
   OD-2, `specs/186-aggregate-ports/`). When another module, an overlay or an integration needs to
   write an aggregate you own, **extend that aggregate's write port**; do not publish a new port
   shaped by the one call somebody asked for. That shape is what this item exists to stop: three
   Organization write ports were published in one month, and Organization still could not be
   re-parented or moderated from server code.
   1. **One per aggregate**, named `<aggregate>CommandPort` — container name and interface alike —
      declared in your contracts file beside the aggregate's read port, with the `Container name:`
      marker. An extensible host (`CUSTOM_FIELD_HOST_BINDINGS`) has exactly one.
   2. **Each method runs exactly one of your Commands** — the one your admin route for that
      operation runs, from the same factory under `src/backend/commands/`, so the port fires the same
      command hooks and writes the same audit entry as the admin path. If the admin path is not a
      Command yet, convert it first, on both paths, keeping its audit action string (Principle
      XIII). Whatever the route does outside its write — a notice, a cache invalidation, a reindex —
      moves to where the port call reaches it too.
   3. **The actor is ambient**; there is no `actorAdminUserId` parameter. A worker calls under
      `withSystemScope(reason)` or `withSystemScopeActingFor(adminUserId, reason)`, a detached caller
      opens a scope with `enterSystemScope` (item 10a). A call with no administrator is the existing
      `system` actor — there is no `automation` actor kind (D-293.6) — and the integration names
      itself with a `source` code in the call's options, recorded in the audit entry.
   4. **The last parameter is the shared options object** (`extensions`, `expectedVersion`,
      `source`). Its contract type is `AggregateCommandOptions` (`specs/186-aggregate-ports/`
      `data-model.md`); `OrganizationCommandPortOptions` is today's form of it and becomes its alias.
   5. **Refusals are your admin route's**, as the platform's `HttpError` with its `code`. A status
      change whose callers answer a third party (a payment callback) may return its refusals as an
      outcome type instead, and says so in the method's JSDoc.
   6. **No permission check, no reads, no optional methods.** The caller is the gate, so the port is
      never resolved for a customer-facing route; reads belong on the read port; an optional method
      is refused (D-97.3, `check:port-shape`).
   7. **A call is its own Command transaction**, made after the caller's own commit. Atomicity with
      another module's write is a `beforeCommit` command hook, not a port call.
   8. **Say what happens when you are off**, in the port's JSDoc, in `module-activation.md`'s words.
      A consumer declares the edge (item 4, or `refuses-without` under item 4a), resolves the port
      per use (item 3) and never wraps the call in a bare `catch` (item 7).
   9. **A capability port beside it** is allowed only for semantics the aggregate port does not
      have — a bulk report, an announcement, a child-Command factory for your own Commands — and
      its JSDoc says which. A port superseded by an aggregate port delegates to it and is
      deprecated.
   10. **A published method changes incompatibly only after one release that deprecated it**
       (D-293.3, OD-4), and the one exception is a ruled break (D-293.7). The tiers, the deprecation
       grammar and the exception are `contract-surface.md`'s, which is their single home.

   The port's doc block opens with the container name, the owner and this item's three promises —
   one audited Command per method with the ambient actor, no permission checked, called after
   your own commit — and then the owner-off sentence of sub-item 8.
2b. **A record you own can be merged; a record you reference must follow** (`specs/192-organization-merge/`,
   D-299). The platform merges two records of one host type (`organization`, `project`): the loser is
   archived with a pointer to the survivor, and every module holding a reference to it moves its own
   rows, in its own step, through its own audited Commands — never another module's tables.
   1. **A persisted property that references a host is declared by its own module** — any
      `organizationId`, `organizationIds`, `*OrganizationId(s)`, or `projectId` / `*ProjectId` outside
      `projects`, the key of a side table on a host (`extends`) whatever it is called, plus a
      polymorphic column (`scope = 'organization'`) — in the manifest's
      `merge.participates`, with a disposition per reference (`re_point`, `union`, `survivor_wins`,
      `survivor_wins_fill_gaps`, `sum`, `stricter`, `kept`) and a phase of the host's.
      `check:merge-participation` fails the build for an undeclared one, and the platform refuses a
      merge start (`409 RECORD_MERGE_PARTICIPATION_INCOMPLETE`) while an effectively present module
      holds one, an overlay module included; `endora generate` warns an instance about its own. A
      participation of only `kept` and plain `survivor_wins` writes nothing and needs
      no phase and no participant.
   2. **A participation that moves rows registers its participant** —
      `ctx.merge.participate(host, key, participant)` under the declared key; composition refuses a
      declaration without its registration and the reverse. The participant
      (`MergeParticipant` in `@endora-commerce/contracts`) previews what is still the loser's and
      moves at most `batchSize` rows per `applyBatch`, in **one** Command of its own
      (`<prefix>.merge_reassign`, irreversible, no event, audit `objectType` = host type,
      `objectId` = survivor, `stateAfter = { mergeId, loserId, moved, ids }`), consuming loser-side
      state so a re-run never duplicates. It checks no permission and no presence: the host's start
      was the gate, and the runner never calls a module that is off — its step is deferred and runs
      when the module is back. Prove it with `expectMergeParticipant`
      (`@endora-commerce/test-kit/merge`). Where the owner has an aggregate port, the same Command is
      also published on it (item 2a).
   3. **The host module** declares `merge.hosts` and registers `ctx.merge.host(type, impl)`; it owns
      the preview, the start / cancel / resume / finalize Commands (calling the root-registered
      `recordMergeService`), the archive pointer and the `<host>.merged.v1` event. Its own records
      are moved by its structure step, declared under the reserved key `host-structure`.

3. **Reading someone else's port** — `lazyPort<T>(ctx, 'literalPortName')`. **Never resolve a
   port into a singleton**: Awilix strict mode refuses the capture, and it is right to — a
   captured gate keeps answering after its owner is switched off. The name must be a **string
   literal**, or `check-port-dependencies.ts` cannot see the edge (a `port(ctx, name)` helper
   once hid fourteen resolutions, several registered by nobody, while the check read clean).
   **`T` is a contract type from `packages/contracts/`, never the provider's class** — and not
   a `Pick<>` / `ReturnType<>` / `InstanceType<>` over it either, since each of those imports
   the class. A module may not name a file in another module's directory in any specifier
   shape, `import type` included; `check:module-boundary` is the ratchet, and the 674 edges
   standing when it landed are ledgered per consumer module under
   `backend/scripts/ledgers/cross-module-imports/` while feature 075 drains them.
4. **Declare the edge** — resolving a port owned by `X` puts `X` in your manifest
   `dependencies`. That is what makes the edge real to the lifecycle, the migration order and
   an operator switching `X` off. The port check fails the build without it.
4a. **Say what happens when `X` is off.** `check-port-dependencies.ts` also builds the
   **deactivation-consequence ledger** (feature 074): every cross-module edge into a
   switchable module answers one of four ways — it fails closed at the seam, it degrades as
   your `nonBindingDependencies` entry declares, it is a boot-time contribution the host
   filters, or it is schema-only. An edge that answers none fails the build, and the three
   shapes that do are all fail-*open*: a captured cross-module registration, a read of an
   ungated registry whose owner states no absent-owner policy, and a gated port resolved
   before the first request. **The first of the four has a manifest spelling too**, since the
   owner ruling of 2026-08-25: `nonBindingDependencies` kind **`refuses-without`**, whose
   `whenAbsent` is the sentence the operator reads instead of a translated default. Reach for
   it when the honest answer is "this operation stops" and putting `X` in `dependencies` would
   make `X`'s activation control a dead switch — which it does whenever the *dependent* is
   `nonDeactivatable`. It is held to three things nobody has to remember: the name is a
   `di.providePort` registration, the manifest does not also bind `X` (one edge, one claim, in
   one place — `defineModuleManifest` refuses the pair), and the entry carries a sentence.
   The classification is not CI bookkeeping: the same artefact is what
   the operator's confirmation dialog **will** render, which is feature 074's deliverable
   (issue #121, in flight). Today's dialog is a bare `window.confirm` naming the module and
   nothing else (`admin/src/modules/platform/ModuleActivationControl.tsx`), so classifying an
   edge is currently answering the question that dialog cannot yet ask — write the entry for
   the operator who will read it, not for the check. See
   `docs/docs/architecture/kernel.md` § *The deactivation-consequence ledger*.
4b. **All four of those answers are about an owner an operator *switched off*. An owner an
   instance *never installed* is a different question, and you do not answer it** (owner
   ruling, 2026-09-12). `endora new instance` writes the modules declaring
   `activation.nonDeactivatable` closed over `dependencies` and over **nothing else**, so a
   `contributes-to` edge — whose whole purpose is to withhold that claim — is precisely a
   promise that the owner may be missing from a client's tree. In this repository every
   module is always composed, so the difference could not arise until an instance executed
   it: a scaffolded instance migrated its 118 migrations and then exited 1 with
   `module 'catalog' failed in its boot hook: Could not resolve 'promptActionToolRegistry'`.
   The platform now **drops** a contribution whose registry is not in the composition, so a
   contributor pushes without knowing whether the registry exists and writes nothing for
   this. Do not add a guard at the call site, do not probe presence (item 4a's first bullet
   and `module-activation.md`'s boot-hook rule both still hold), and do not reach for
   `dependencies` to make the owner appear — that decides Principle XVII's availability axis
   by accident of one hook. The mechanism is narrow by construction and covers
   `contributes-to` **only**: a push can be dropped because nothing observes the result,
   while a `degrades-without` read is a pull whose declaration promises a *degrade* rather
   than a silent no-op. See `packages/platform/src/kernel/contribution-sinks.ts`, which
   carries the reasoning and the bound.
5. **Routes, workers, subscribers** — `ctx.routes` / `ctx.worker` / `ctx.subscribe`. These
   already apply the gating wrappers; do not call `defineModuleRoutes` and friends by hand.
   **A decision other modules take part in** is a policy point, not a port: the owner binds it
   with `ctx.policyPoint`, a contributor registers with `ctx.policyParticipants` and declares the
   same entry in its manifest's `policyContributions`. A participant decides and never writes.
   The rules — combiners, budgets, failure treatment, origin tiers and the package grant — are
   `docs/docs/architecture/kernel.md` § *Policy points* (`specs/188-policy-points/`).
6. **Settings your module owns** — read them through `settingsReadPort` inside the module.
   A knob a root resolves on the module's behalf is a knob that drifts between the two roots,
   and repeatedly did.
6a. **A gated port may not be resolved where a throw has nowhere to go — and error
   serialisation is the case nobody expects.** `module-activation.md` already says presence is
   *decided* before the work at an entry point with no caller to answer (a timer, a boot hook, a
   signal handler).
   The same rule holds one layer down, inside a reply Fastify is **already serialising as an
   error**: a `ModuleDisabledError` raised there cannot be routed back through `setErrorHandler`,
   so the reply degrades to Fastify's fallback shape — no `error.code`, no `error.details`, no
   `error.requestId` — and the admin's API client reports `undefined: undefined`. Measured
   in feature 080's T052 (against `@endora-commerce/api-client`, the package D-202 has since
   deleted; the envelope is unchanged and so is what a client reads off it), where converting one
   entity read to a gated port broke **every** error
   answered to a signed-in admin while the owner was absent, whatever the error was. The remedy is
   the one every other exit from that hook already took: guard the decoration and answer the
   untranslated payload. That is **not** a `catch` hiding a capability's absence — the caller still
   gets the full refusal, in the fallback language — and `check:port-catches` reads it as such.

7. **Never wrap a port call in a bare `catch`** — it swallows `ModuleDisabledError` and turns
   fail-closed into fail-open. Where a degrade genuinely belongs, put it inside the owner's
   implementation and express it in the return type
   (`allowedIdsFor(): Promise<string[] | null>` is the worked example). Where a **narrow**
   tolerance is genuinely correct — a per-item import failure, a compensating cleanup — keep
   the `catch` and make `rethrowIfModuleDisabled(error)` its first line, with a comment saying
   why the tolerance is right; "defensive" is not a reason. Enforced by
   `pnpm --filter backend run check:port-catches`, which also refuses a *conditional*
   re-throw: `ModuleDisabledError` is an `HttpError`, so a status-code test lets it through by
   accident rather than by decision. It follows the port **through the value**, not the
   `lazyPort` literal (issues #133/#113): a `catch` around a holder the port was constructed
   into, or around a name a composition root contributed, is the same violation. Run it with
   `PORT_CATCH_WHY=1` to see why a name reads as a port. A site whose **every** gate belongs to
   a module the platform refuses to switch off is reported as `OWNER LOCKED` instead: the
   presence answer is unreachable, so there is nothing to drain and a ledger entry over one
   reads stale (D-63). That classification is derived from the manifests on every run, never
   written into a reason — un-lock the owner and the site is a violation again, in the same run.
8. **One registration pass, one boot phase (D-45).** A root calls `composeModules(MODULES, …)`
   once and `runBootHooks()` once, immediately before it builds the Fastify app — so **a boot
   hook may resolve anything**, whichever module registered it. Registration itself resolves
   nothing (`compose.ts`'s `registering` guard), which is what makes its order meaningless.
   The one ordering rule left is for the **root**: a contribution over a name a module
   defaults goes in the single slot between `composeModules(MODULES, …)` and `runBootHooks()`
   — earlier and the module's default overwrites it, later and a boot hook has already read
   that default. **That slot is a method** (issue #52): write
   `composedModules.contribute({ name: value })`, never `registerValues(container, …)` after
   the compose call. The early edge is then structural — there is no object to call it on
   until every module has registered — and the late edge throws
   `ContributionWindowClosedError`. `registerValues` stays legal *above* the compose call, for
   a host value no module defaults (`redis`, `eventBus`, the `*RunWorkers` flags): there is no
   window because there is nothing to overwrite.
9. **Install-time work goes in `manifest.ts`, never in the context.** `ctx.onBoot` is the
   only lifecycle hook a `ModuleContext` carries; `ctx.onInstall` / `ctx.onUninstall` were
   deleted (D-46) because `module:install` composes nothing, so a hook the container
   collected could never fire. Export `installHook` / `uninstallHook` from the module's
   `manifest.ts` — the composer generator wires them. Their contract, in full: the hook is
   **idempotent by contract** (it re-runs after a failed install and after a
   soft-uninstall → install cycle); a **failing install hook aborts the install** and reverts
   that run's migrations; a **failing uninstall hook removes nothing**; **`ctx.hard`**
   discriminates soft from destructive uninstall, so cleanup sits behind
   `if (!ctx.hard) return;`; **neither hook fires on activation or deactivation** — that is
   the other axis (Principle XVII) and no hook may be added to it; and the hook context is
   `{ em, redis, log, module }` (`+ hard`), which cannot carry services.

   **Read the clause about the activation axis as being about *that* axis and nothing else.**
   It forbids a hook on activation/deactivation, and D-46 forbids `ctx.onInstall` in the
   container. Neither sentence is about **boot**, and a compression of the two into *"no hook
   at boot, because item 9 says so"* has been written down once already and was wrong: the
   reason a hook may not run from boot convergence is not this item. It is that
   `loadModulePresence` runs before `DefaultChannelReconciler`, so a hook there has strictly
   *less* context than at install; that `install` holds `acquireLock()` where the reconciler
   holds nothing, while an instance composes in two processes (`start` and `worker`); and that
   `install` turns a hook failure into `install-failed` with that run's migrations reverted,
   where at boot a seeding problem becomes a platform that will not start.

   **`module:install` is the only thing that runs your hook, and `db:fresh` is not it.** Boot
   convergence writes `state='installed'` for a shipped manifest with no row and runs no hook
   — it stamps `module_registrations.bootConvergedAt` and warns, naming
   `module:install <id>`, and `install` then completes such a row rather than answering
   `already-installed`. So `pnpm run setup` (`db:fresh` **then** `module:install --all`) is the
   dev sequence that exercises a hook you just wrote; `db:fresh` followed by `pnpm run dev`
   leaves a boot-first database. That path silenced hooks unnoticed until 2026-09-19 for one
   reason only — until feature 134's W7 the tree declared **no** `installHook` at all, so there
   was nothing for it to silence.
9a. **A hook's only cross-module seam is the owner's published install surface, imported as a
   *runtime* binding and constructed over `ctx.em`** — the inverse of item 3, for one reason:
   there is no container at install. `ModuleLifecycleContext` carries no cradle, **both**
   orchestrator construction sites pass `{ orm, redis, em, auditLog, registry }` and no
   container, and D-46 deleted `ctx.onInstall` because `module:install` composes nothing — so
   `lazyPort` and `CommandBus.run` are both unavailable here and "resolve it from the container
   instead" is not an alternative that exists. Publish the **type** on the owner's `./ports`
   subpath (`EntityManager`-taking, the `em` required and never optional, D-169) and **one
   factory** on its `./install` subpath — a pure re-export layer (`module-package-layout.md`
   **R11**, D-251), and **not** `./backend`: R7's consequence is *"every reach into `<pkg>/backend` really
   is a wiring reach"*, which a seed factory there makes false for every module that adopts the
   seam, and the barrel costs a consumer most of an import graph it never calls in every process
   besides. The consumer imports both halves by bare specifier. Do **not** answer
   this with raw SQL against the owner's table: it is neither of Principle I's two forms, and
   once the two modules are in different repositories it is the only shape that carries no
   version range and no compile-time signal at all. The classification consequence is known and
   accepted rather than discovered: contract surface is the subpath exporting **no** runtime
   binding, so the factory import is a **reach** and takes a `cross-module-imports` ledger key
   where the type-only half would not — and `manifests:generate` renders a **required** peer for
   it, because an npm edge that *coincides* with the consumer's declared manifest `dependencies`
   entry is not the substitute-for-a-lifecycle-edge R4 refuses. That is the right trade at this
   seam and **only** at this seam — wherever a container exists, item 3 still governs. Worked family:
   `specs/134-paid-module-extraction/contracts/foreign-write-repair.md`.
10. **The platform may not import a module (D-52/D-53), and the subject is the whole
   package.** D-52 named `src/kernel`, `src/http`, `src/events` and `src/tenancy` as one rule
   rather than one plus three peers: the kernel does not compile without them (five kernel
   entities take `@GlobalEntity()` from `src/tenancy`, four kernel files take `HttpError` from
   `src/http` as a value), so a peer allowed to name a module is a kernel importing modules
   with **one extra hop**. That argument counted hops between source directories that might
   become different packages; they did not, and the hop is now **zero** — every directory of
   `@endora-commerce/platform` compiles into one artefact behind one `dependencies` block, and
   every module package depends on it, so a module named anywhere under `packages/platform/src`
   closes the cycle. A platform file that needs something a module owns takes it **by injection
   from a composition root** — the pattern `ErrorEnvelopeOptions` uses.
   **This paragraph read *"`src/db`, `src/overlay` and `src/commands` are not platform
   roots"*, and it is the worked example of a sentence that kept its words while its subject
   moved.** Those were D-57's three carve-outs about directories of the **application**, each
   with a premise that the relocation retired: `src/db` "imports every module by construction"
   (`packages/platform/src/db/` imports none — the generated registries stayed in
   `backend/src`), `src/overlay` is "per-deployment resolution" (the platform's is the loader,
   and the overlay root and the id claims are parameters), and `src/commands` was left open in
   as many words — *"a real open item F4 must close"*. F4 is closed and all three are in the
   package. **Do not write the roots down**: `check:kernel-boundary` derives them from the
   platform member's own directories (`specs/110-instance-repository/` T118a), so the next one
   is judged by existing.
10a. **Tenant context a module establishes: `withSystemScope` and `enterSystemScope`, never
   `withOrgScope` — ruling D-285.** The platform implements both escape-hatch tokens in
   `packages/platform/src/tenancy/escape-hatch.ts`; the published `@endora-commerce/platform/tenancy`
   barrel carries one of them, and that is a decision, not an oversight
   (`backend/test/unit/kernel/published-surface.test.ts`, `NOT_PUBLISHED`).

   > **D-285 (owner, 2026-10-03) — `withOrgScope` stays host-only.**
   >
   > 1. `withOrgScope` stays off the published `./tenancy` barrel. The platform and its composition
   >    roots may call it; a module may not.
   > 2. A module establishes or widens tenant context only through what the barrels publish:
   >    `withSystemScope(reason, fn)` from `./tenancy` to widen an execution that already has a
   >    context, `enterSystemScope(reason, fn)` from `./kernel` to start a detached one (a worker, a
   >    timer), and the platform's tenancy guard — the `org` / `customerAccount` filters and
   >    `orgConstraintFor` — for request-scoped work. Work about one organisation runs under a system
   >    scope and constrains by `organizationId` itself.
   > 3. This does not amend Principle XI. The escape hatch is still the two greppable, audited
   >    tokens; this ruling settles which of them the published surface carries.
   > 4. **Revisit** when a concrete module — first-party, paid or third-party — needs work pinned to
   >    one organisation that a system scope plus an explicit `organizationId` constraint cannot
   >    express safely: typically a call into another module's service that relies on the ambient
   >    `org` filter and takes no organisation id. The acceptance probe's single-org leg waiting on a
   >    published context runner (`backend/scripts/acceptance/instance-tenancy-probe.ts`) is the same
   >    condition seen from a test. Publishing it then is an additive change to `./tenancy`, made by a
   >    later ruling that says it amends this one: the name moves from `NOT_PUBLISHED` to the
   >    expected set, with a changeset.
11. **CI** — `pnpm --filter backend run check:port-dependencies`, `check:port-catches`,
   `check:kernel-boundary`, `check:module-boundary`, `check:container-imports`,
   `check:subscribe-seam`, `check:entry-presence`, and
   `pnpm --filter backend exec vitest run test/contract/kernel/harness-parity.test.ts`
   (drift between the two composition roots, as an explicit draining ledger).

## Backend, admin and the neutral layers

**A module package compiles in two runtimes, and neither layer imports the other** (issue
#2745). `src/backend/` runs in Node and is compiled by `tsconfig.json` / `tsconfig.build.json`;
`src/admin/` and `src/admin-ui/` are a browser bundle compiled by `tsconfig.ui.json`, with the
DOM lib and no `node` types (feature 091, R12). A `tsconfig` program compiles every file an
import reaches, so one import across the line puts the other runtime into the program. **Tests
count**: a test is part of a program like any other file. A backend test may not import admin
code, and an admin test may not import backend code.

**When both layers need the same code at run time, it lives in a neutral layer.** If only one
layer needs it at run time, it stays in that layer, and so does its test. A test that crosses
only to compare two copies, one per layer, is split: each layer's test pins its own copy to the
same literal.

**The neutral layers are the ones that already exist; there is no new catch-all.** When the
shared code is none of the kinds the table names, the module uses **`src/neutral/`**, the one
name this convention gives. Adding it is a layer like any other: register `['neutral',
'./neutral']` in `LAYER_SUBPATHS` (`backend/scripts/lib/module-package-manifest.ts`) and a
meaning in `MODULE_SUBPATH_MEANINGS` (`backend/scripts/lib/package-identity-files.ts`) in the
same merge request, because `layerInventoryOf` refuses a `src/<layer>/` directory that is not
mapped.

**The rule for a neutral layer is the same for each of them:**

- it holds pure code;
- it imports only its own neutral layers, the package's own JSON bundles, and
  `@endora-commerce/contracts`; a test of the layer may add `vitest`;
- it uses nothing that needs Node or a DOM, whether by import or as an ambient global;
- it never imports the admin or the backend layer.

A neutral layer is **not** a UI-program layer: it is not in `UI_PROGRAM_LAYER_DIRECTORIES` or in
any `tsconfig.ui.json`'s `include`. The backend program compiles it as part of `src/**`, and
every admin program that imports it compiles it through that import, under `types: []`. Both
programs must type-check it, and that is what catches an ambient global such as `process` or
`document`. `check:module-layers` holds the imports.

**It is not open to another module either.** None of the neutral layers is in
`FOREIGN_CONSUMPTION_SUBPATHS`, so another module that reaches one is a counted reach under
`check:module-boundary`. Code another module needs goes on a port (item 3).

| Layer | Where | What it is | Who may import it | Held by |
| --- | --- | --- | --- | --- |
| `backend` | `src/backend/` | The composition root and everything it registers (Node) | The module's own backend; its manifest, lazily (item 9); its `./install` re-exports; its migrations. Not the admin side | `check:module-layers` (`admin-imports-backend`) |
| `admin`, `admin-ui` | `src/admin/`, `src/admin-ui/` | The admin contribution and the components published for other modules' screens (browser) | The admin side; `admin-ui` also another module's admin (D-191). Not the backend | `check:module-layers` (`backend-imports-admin`) |
| `document` | `src/document/` | Neutral. React-free document texts and key maps (`quote_requests`' quote PDF texts, issue #2582) | The module's own backend and admin | `check:module-layers` (`neutral-layer-import`) |
| `neutral` | `src/neutral/` | Neutral. Any other code both layers run, when no other name fits. No module has it yet | The module's own backend and admin | `check:module-layers` (`neutral-layer-import`) |
| `email` | `src/email/` | Neutral. The e-mail renderers of the module's own blocks (`specs/141-module-block-renderers/contracts/block-renderers.md` §1, §3). The precedent; its allowed set also has `@endora-commerce/email-components/render/*` | The module's own backend and admin | `check:block-renderers` (`email-layer-import`) |
| `ports` | `src/ports/` | Type-only port interfaces other modules resolve this one through | The backend of this module and of others; `./install` consumers. Not the admin side: ports name `@mikro-orm/postgresql` and platform types, so the layer is **not** neutral | Text only |
| manifest | `src/manifest.ts` | The module's declaration. It lazily `import()`s backend bodies (install, demo, CLI), so it is **not** neutral | Every layer's tests, and the backend. Not admin run-time code: a bundle following its lazy imports would carry the backend | Text only; the check sees one hop, not this transitive one |
| `i18n` | `<package>/i18n/` | The translation bundles (JSON), at the package root | Every layer, the neutral ones included | Nothing to judge |
| `contracts` | `src/contracts/` | The module's own vendor contract module (`specs/134-paid-module-extraction/` E5). No module has it yet | The module's own backend and admin | Text only |
| `install` | `src/install/` | Re-exports of backend factories for another module's install hook (item 9a) | Another module's `installHook`. Not the admin side | Text only |
| `migrations` | `src/migrations/` | Schema migrations (Node) | The platform's migrator; the module's own backend tests. Not the admin side | Text only |
| `test-support` | `src/test-support/` | Development-only test doubles and fixtures | Tests only. Not run-time code | Text only |
| `storefront` | `src/storefront/` | Storefront block renderers (spec 141 §2) | The storefront's generated registry | `check:block-renderers` |

**`check:module-layers` reads every specifier shape**: `import`, `import type`, `export … from`,
dynamic `import()`, `import()` types, `require()` and the path given to `vi.mock` and its
siblings. It also reads both spellings, a relative path and the package's own name
(`@endora-commerce/mod-<id>/backend`, `/admin`, or a deep path below either). It judges one
hop; the transitive manifest case in the table is the stated gap. Its row in
`check-inventory.md` lists its findings and exit codes. Overlay modules under
`backend/src/apps/` have a flat layout and no layers, so it does not read them.

Full guide, including the contribution-point rules and the request scope:
`docs/docs/architecture/kernel.md`.

