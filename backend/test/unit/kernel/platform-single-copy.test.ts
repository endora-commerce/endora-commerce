/**
 * The platform is **one copy**, and the two specifier shapes reach it (feature
 * 080, the platform relocation).
 *
 * ## What this file used to say
 *
 * It was `host-package-copy.test.ts`, and it asserted the opposite over the same
 * population: `@endora-commerce/platform` emitted its `dist` from
 * `rootDir: ../../backend/src`, so the package was
 * `backend/src/{kernel,http,tenancy,commands,events}` compiled a second time.
 * The application ran the originals; anything resolving the bare specifier ran
 * the copy. **57 identity-bearing exports across the five subpaths, none of them
 * shared.** Its stated retiring condition was a symbol becoming shared, and this
 * merge request is that: the five directories moved into the package, the
 * application reaches them through re-export shims forwarding to the same build
 * output the `exports` map serves, and the same 57 values are now the same 57
 * objects.
 *
 * **That 57 is a residue that shrinks, and the shrinking is the point.** A value
 * is comparable only while the application still spells it twice, so every shim
 * `specs/110-instance-repository/` T119 deletes takes its names out of the
 * comparison — 57 -> 51 at the first batch, and 0 on the day
 * `RELATIVE_HOST_REACHES` empties, when every published subpath is `unshimmed`
 * and this file's second assertion has no subject left. That is not a weakening
 * to plan around: the hazard is a **second** spelling, and a subpath with one
 * spelling cannot hold two objects. What must not shrink is `distinct`, which
 * stays empty over whatever population survives.
 *
 * It is inverted rather than deleted because the property is not self-evident
 * and nothing else in the tree holds it. Two specifier shapes for one set of
 * files is a standing hazard — a `paths` alias, a second `dist`, a shim
 * re-pointed at `packages/platform/src` — and every one of those is invisible to
 * `tsc`, which compares types and never module identity.
 *
 * ## What it asserts, and what makes it two-way
 *
 * Per shimmed subpath: every identity-bearing export the bare specifier and
 * the application's own shims both carry is the **same object**, and none is
 * two. Both directions fail. A name that goes back to being two objects fails
 * the first assertion; a subpath that stops being measured at all, or one whose
 * shim directory is there and holds nothing, is exit 2 from the probe rather
 * than a shorter list here.
 *
 * **A declared subpath the application does not reach is a third state and is
 * asserted as one** (D-160.14). `./migrations` is one: the frozen historical
 * prefix is data the platform carries with no second copy in the application, so
 * there is one route and nothing to compare. The probe reports it as `unshimmed`
 * and this file holds *both* lists to an expected set, so a subpath moving
 * between them — a shim deleted, a new barrel arriving unmeasured — fails.
 *
 * `./composition` was in that third state until
 * `specs/115-lifecycle-container-move/` Phase 2, and wrongly: the probe's
 * application side was a walk of `backend/src/<subpath>/`, and that barrel
 * re-exports out of `http/`, `kernel/` and `tenancy/` because a composition root
 * does. So `registryCache` — reachable at
 * `backend/src/kernel/lifecycle/registry-cache.ts` and at
 * `@endora-commerce/platform/composition` — was two spellings compared by
 * nothing. The probe's side two is now the union of the directory walk and the
 * barrel's own targets, and the five published subpaths' 57 is unchanged by it.
 *
 * The population is read off the two module namespaces by
 * `test/helpers/platform-single-copy-probe.ts`, never listed here, so a barrel
 * that gains or loses a name changes the number instead of leaving a stale one
 * (D-100). Type-only exports are absent from both namespaces by construction,
 * which is the correct population: types are erased and cross a copy boundary
 * for free — which is exactly why the acceptance criterion was 9/9 throughout
 * the year the duplication stood.
 *
 * The measurement is spawned because it imports every shim in the tree, which
 * pulls the platform's six entity classes into MikroORM's one global metadata
 * storage. That is harmless once and cannot be undone, so it must not happen in
 * a fork the rest of the suite shares.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_ROOT = join(HERE, '..', '..', '..');
const TSX = join(BACKEND_ROOT, 'node_modules', '.bin', 'tsx');
const PROBE = join(BACKEND_ROOT, 'test', 'helpers', 'platform-single-copy-probe.ts');
const CROSS_BOUNDARY_PROBE = join(
  BACKEND_ROOT,
  'test',
  'helpers',
  'platform-cross-boundary-probe.ts',
);

interface SubpathComparison {
  readonly subpath: string;
  readonly shims: number;
  readonly shared: readonly string[];
  readonly distinct: readonly string[];
}

interface SingleCopyMeasurement {
  /** Every subpath the host's `exports` map declares. */
  readonly declared: readonly string[];
  /** The subpaths the application also reaches through shims — the comparison. */
  readonly comparisons: readonly SubpathComparison[];
  /** Declared, reached by the bare specifier only: nothing to compare. */
  readonly unshimmed: readonly string[];
}

interface CrossBoundaryResult {
  readonly packageThrowIsApplicationError: boolean;
  readonly applicationThrowIsPackageError: boolean;
  readonly oneSalesChannelClass: boolean;
  readonly discovered: readonly string[] | string;
}

function spawnProbe<T>(probe: string): T {
  const result = spawnSync(TSX, [probe], { encoding: 'utf8', cwd: BACKEND_ROOT });
  if (result.status !== 0) {
    throw new Error(
      `${probe} exited ${String(result.status)} — a probe here refuses rather than ` +
        `reporting a clean tree it never read:\n${result.stderr}`,
    );
  }
  const line = result.stdout.trim().split('\n').at(-1) ?? '';
  return JSON.parse(line) as T;
}

function measure(): SingleCopyMeasurement {
  return spawnProbe<SingleCopyMeasurement>(PROBE);
}

describe('the platform is one copy (feature 080, the relocation)', () => {
  const measurement = measure();
  const comparisons = measurement.comparisons;

  it('accounts for every subpath the host declares', () => {
    // Derived from the `exports` map by the probe, so a subpath arrives
    // accounted for rather than silently unmeasured. The count is deliberately
    // not written in prose beside the list: it moves with the map, and a derived
    // number copied into a sentence is what goes stale (D-100).
    expect([...measurement.declared].sort()).toEqual([
      'cli',
      'commands',
      'composition',
      'db',
      // `specs/110-instance-repository/` T119b. `demo/` was the one platform
      // directory with a barrel and no subpath at all, so nothing here measured
      // it and five application files reached it by relative path.
      'demo',
      'env',
      'events',
      'http',
      'kernel',
      'lifecycle',
      'migrations',
      'overlay',
      'packages',
      'tenancy',
    ]);
    // `./migrations` is reached by the bare specifier alone: the frozen
    // historical prefix (`specs/110-instance-repository/` R1.5) is data the
    // platform carries with no second copy in the application, and one route is
    // not a duplication. Asserted rather than filtered out, so a subpath that
    // lost its application reach lands here and fails.
    //
    // `./composition` was in this list until `specs/115-lifecycle-container-move/`
    // Phase 2, and it described the walk rather than the tree: that barrel
    // re-exports out of `http/`, `kernel/` and `tenancy/`, so its application
    // spelling is a shim under one of *those* directories and the old
    // per-directory walk could not see it. `registryCache` — the module-scoped
    // singleton whose second copy no `state-changed` message reaches — was
    // reachable both ways throughout and compared by nothing.
    //
    // `./env` joined `./migrations` with `specs/117-instance-bring-up/` Phase 1
    // and for the same reason: the environment-input declaration is data the
    // platform carries, its readers are the CLI and `endora doctor`, and the
    // application reaches it through no shim at all. One route is not a
    // duplication.
    //
    // **`./lifecycle` very nearly joined them with
    // `specs/115-lifecycle-container-move/` Phase 7, and the reason it did not
    // is worth more than the reason it might have.** That phase re-pointed the
    // 112 reaches in `backend/test/**` and deleted the last nine re-export
    // shims, which is every file this comparison's side two had held since
    // Phase 2. What keeps the subpath here is the one application file that was
    // never a shim: the manifest-registry binding, `registered-manifests.ts`,
    // which re-exports three of the platform's names under its own path because
    // 121 files import that path (D115-2 keeps every name it exported). A
    // re-export is a second spelling whatever the file's purpose is, so the
    // comparison is real and is three names wide rather than the whole barrel.
    // `./db` arrived with `specs/110-instance-repository/` T116 and is
    // comparable for `./overlay`'s reason, with one extra property worth
    // stating: what the application keeps under `src/db/` is not a shim but a
    // **binding** — the two committed registries a relocated platform file may
    // not import (R7.4), and the four files that hand them over. Those files
    // re-export the platform's pure halves (`configuredMigrationsFrom`,
    // `migrationOwnershipOf`, `orderMigrations`, the naming strategy), which is
    // what makes the comparison real; the functions they *declare* are
    // deliberately named apart from the platform's — `coreMigrationOwnership()`
    // takes this build's registry, `committedMigrationOwnership(sources)` takes
    // any — because two objects under one name is what this file's second
    // assertion is unable to tell from a duplication.
    //
    // `./overlay` and `./packages` arrived with `specs/110-instance-repository/`
    // T113 and T114, and they arrive **comparable** rather than `unshimmed`:
    // both directories keep an application half — the shims T119 drains, plus
    // the bindings that supply what a relocated platform file may not reach
    // (R7.4) — so both spellings of every moved value are live in one process,
    // which is precisely the state this file exists to measure.
    // `./cli` arrived with `specs/110-instance-repository/` T117 and is
    // comparable on the plainest terms of any member here: the host's side of a
    // module-declared command moved **whole**, so what `backend/src/cli/`
    // keeps is one re-export shim and no binding at all — the first file on
    // this chain that left nothing behind. Its neighbour in that directory,
    // `demo-command.ts`, was the application's own and forwarded to nothing;
    // `specs/123-oss-install-experience/` G2 moved it to
    // `packages/platform/src/demo/host-command.ts` and the directory now holds
    // the shim alone.
    //
    // **`./events` joined them with `specs/110-instance-repository/` T119, and
    // it is the first subpath to arrive here by *draining* rather than by never
    // having had a shim.** `backend/src/events/` held exactly one file,
    // `bus.ts`, and its 76 consumers now name the bare specifier — so the
    // directory is gone and the subpath has one spelling. Every subpath above
    // reaches this state as its last shim goes; `unshimmed` growing is the
    // ledger emptying, seen from the other side.
    //
    // **`./http` and `./demo` joined them with T119b, and between them they are
    // both ways a subpath reaches this side.** `./http` drained: its directory
    // held two shims, `error-envelope.ts` and `trusted-proxy.ts`, and with their
    // consumers re-pointed `backend/src/http/` is gone — the same event `./events`
    // recorded one task earlier, and the reason `http: HttpError` is no longer in
    // the named list below. `./demo` arrived the other way round, by being given
    // an address it had never had: it was a platform directory with a barrel and
    // **no subpath at all**, so it was in neither list here and its five
    // application consumers reached `packages/platform/dist/demo/` by relative
    // path. Declaring `./demo` and deleting that shim puts it straight into
    // `unshimmed` — one spelling from the day it had any.
    expect([...measurement.unshimmed].sort()).toEqual([
      'demo',
      'env',
      'events',
      'http',
      'migrations',
    ]);
    expect(comparisons.map((entry) => entry.subpath)).toEqual([
      'cli',
      'commands',
      'composition',
      'db',
      'kernel',
      'lifecycle',
      'overlay',
      'packages',
      'tenancy',
    ]);
    for (const entry of comparisons) {
      expect(
        entry.shared.length + entry.distinct.length,
        `${entry.subpath} contributed no comparable export`,
      ).toBeGreaterThan(0);
      expect(entry.shims, `${entry.subpath} is reached through no shim`).toBeGreaterThan(0);
    }
  });

  it('duplicates no runtime value between the bare specifier and the application', () => {
    // The failing direction that matters, and the one this file exists for. A
    // name here means the platform has two module records for one source file
    // again — the shape that made `instanceof HttpError` false, left
    // `effectiveState` unpopulated and gave `MikroORM.init` two `SalesChannel`s.
    // Do not ledger an entry; find the second resolution and remove it.
    const distinct = comparisons.flatMap((entry) =>
      entry.distinct.map((name) => `${entry.subpath}: ${name}`),
    );
    expect(distinct).toEqual([]);
  });

  it('shares every value a packaged module would import', () => {
    // The six `blog` takes — the module T040b moves first — named because they
    // are the ones that decided the relocation. Each is a value import in
    // `backend/src/modules/blog/`, and each becomes a bare
    // `@endora-commerce/platform/*` specifier the moment the module is a
    // package. Asserting them by name is what keeps this test from passing on a
    // population that has quietly shrunk to the harmless ones.
    const shared = new Set(
      comparisons.flatMap((entry) => entry.shared.map((name) => `${entry.subpath}: ${name}`)),
    );
    for (const symbol of [
      // `blog`'s 11 entity files classify through it; the platform reads the
      // registry it fills. Principle XI's runtime half.
      'tenancy: GlobalEntity',
      // **`'http: HttpError'` stood here and left with
      // `specs/110-instance-repository/` T119b, and its removal is this guard
      // reporting success rather than being relaxed** — the treatment the three
      // `lifecycle:` names below get, for the same reason. It was the sharpest
      // entry in the list: `http/error-envelope.ts` and
      // `http/interceptors/dispatch.ts` both ask `err instanceof HttpError`, so
      // a second copy rendered every blog 404 and 409 as a 500, with no type
      // error and no failing test. T119b re-pointed the last two consumers of
      // `backend/src/http/`, the directory is gone, and the name now has exactly
      // one spelling — there is no comparison for it to be the subject of, and
      // naming it here would assert that one happened when none did. A second
      // application reach to that file puts it back into side two and re-opens
      // the question in the same run.
      //
      // **One clause of that removal was wrong on the day it was written and is
      // corrected by `specs/110-instance-repository/` T119c.** It read *"the
      // property itself is not unwatched: `instanceof HttpError` is measured in
      // both directions by the cross-boundary probe at the bottom of this file"*
      // — but the same merge request re-pointed that probe's
      // `HttpErrorFromApplication` binding to the bare specifier, so both of its
      // directions had already become one spelling against itself. The removal
      // stands on its first reason, which is sound and sufficient: there is no
      // comparison left for the name to be the subject of. What does not stand
      // is a second instrument cited as covering it. The probe's own header now
      // says so in place, and the same thing has since happened to
      // `SalesChannel` below.
      // A module-scoped singleton (`kernel/lifecycle/effective-state.ts`). The
      // copy's was never populated by the host's registry cache.
      'kernel: effectiveState',
      // Reads the request channel out of an AsyncLocalStorage the copy declared
      // for itself and the host never entered.
      'kernel: getResolvedChannel',
      // An ORM entity class: two of them is
      // `MetadataError: Duplicate entity names are not allowed` (D-160.6).
      //
      // **It survives `specs/110-instance-repository/` T119c and `HttpError` did
      // not, and the difference is one file rather than a judgement.** T119c
      // deleted `src/kernel/sales-channels/sales-channel.entity.ts` with the
      // other five platform entity shims, so this class's *own* second spelling
      // is gone — but `src/kernel/index.ts` re-exports the whole `./kernel`
      // barrel and is a forwarding file, so side two still holds every name on
      // it and the comparison is real. `backend/src/http/` held no such barrel;
      // T119b took its last two files and the directory went with them. The
      // measured consequence: `kernel` fell from 18 shims to 12 and its shared
      // count did not move, which is why T119c left the total below where it was.
      'kernel: SalesChannel',
      // Harmless of the six — a pure function over the `ModuleContext` the host
      // passes in — and listed so the set is the whole one rather than the
      // formerly broken part of it.
      'kernel: lazyPort',
    ]) {
      expect(shared.has(symbol), `${symbol} is not shared`).toBe(true);
    }
  });

  // 59 until 2026-08-25. `enroll` and `verifyTotp` left the kernel barrel with
  // `kernel/crypto/totp` itself, which had no caller once the superseded
  // customer 2FA path was deleted — so this is a published set that shrank by
  // withdrawal, not a sharing that regressed. The number is re-recorded rather
  // than the assertion relaxed: it is the whole point of this file that the
  // count is exact, and a `toBeGreaterThan` here would make the next real
  // duplication invisible.
  it('shares 62 values across the five published subpaths, which is every one still spelled twice', () => {
    // Not a target and not a floor somebody chose: it opened at **57**, the
    // number the superseded `host-package-copy.test.ts` measured as *distinct*
    // over this same population, and it is here so that the inversion is visible
    // as one rather than as a new test that happens to pass. It moves when a
    // barrel does — update it with the barrel, never to make a run green.
    //
    // **And it moves when a shim goes, which is not the same event and is the
    // reason the title no longer says "every one the duplication used to hold
    // apart".** A name is comparable only while the application spells it twice.
    // `specs/110-instance-repository/` T119 took 57 -> 51 by deleting shims and
    // by touching no barrel at all: `./events` lost its only shim and left the
    // comparison entirely (-1), and six of `./http`'s twelve went, taking five
    // of its six comparable names with them (-5). T119b took 51 -> 50 the same
    // way, and it is the arithmetic's cleanest case: `./http`'s last two shims
    // went, so its one remaining comparable name — `HttpError` — has one
    // spelling and the subpath left the comparison entirely. Re-recorded rather
    // than relaxed, for this comment's own reason — a `toBeGreaterThan` here
    // would make the next real duplication invisible — and it reaches **0** when
    // the ledger empties, at which point this assertion retires with its subject
    // rather than being weakened to keep it.
    //
    // **T119c deleted six shims and moved it by nothing, which is worth more
    // than another decrement.** It took the six platform *entity* shims out of
    // `./kernel` — 18 forwarding files to 12 — and every one of the five classes
    // they carried is still comparable, because `src/kernel/index.ts` re-exports
    // the whole barrel and is itself a forwarding file. So the arithmetic is not
    // "one shim, one name": it is *does any application file still spell this
    // name*, and a directory holding a barrel shim answers yes for every name on
    // it until that shim goes too. `./http` fell to zero at T119b because it had
    // no such barrel; `./kernel` will fall when it does.
    //
    // **50 -> 51 is the other event: a barrel moved.** `./kernel` gained
    // `scopeRequestToActor` — how a route gate tells the request scope which
    // actor it accepted — and the application's `src/kernel/index.ts` forwards
    // the whole barrel, so the new name is comparable from its first day.
    // **51 -> 52 is the same event:** `./kernel` gained `verifyPasswordOrDummy`,
    // what a sign-in verifies with when there may be no account.
    // **52 -> 56 is the same event again:** `./kernel` gained the credential
    // attempt throttle `admin_users` and `customer_accounts` each build over their
    // own accounts — `AuthenticationAttemptThrottle`, `addressOrigin`,
    // `ADDRESS_POLICY` and `ACCOUNT_POLICY`. Its two numeric constants are
    // primitives and carry no identity, so they are not counted.
    // **56 -> 57 is the same event, on `./tenancy`:** it gained
    // `withSystemScopeActingFor` (feature 163, S-W2) — a worker's system scope
    // acting for the admin who queued the work — and the application's tenancy
    // shim forwards the barrel, so the name is comparable from its first day.
    // **57 -> 62 is the same event, on `./tenancy`:** issue #305 published the
    // derived-scope readers a module needs once a sales representative's reach
    // is a complement — `orgScopeWhere`, `orgScopeSql`, `reachesNoOrganization`,
    // `assignedOrganizationIdsForRanking` and `orgConstraintForAdminScope`.
    // **62 -> 63 is the same event, on `./tenancy`:** issue #955 Phase 2
    // replaced the synchronous `isOrgInScope` / `ruleVisibleForScope` with the
    // async `orgInScope` / `ruleInScope` (two out, two in) and added
    // `orgScopeTest`, the synchronous predicate a caller takes once.
    // **63 -> 72 is the same event, on `./kernel`:** declared extension columns
    // (`specs/178-extensible-columns/`) published `defineColumnExtension`, the
    // two Zod schema builders, `extensionColumns` and its five errors.
    // **72 -> 81 is the same event, on `./commands`:** command hooks
    // (`specs/176-command-hooks-outbox/` P2) published `CommandHookRefusal`,
    // `currentCommandHookOrigin` and the seven composition refusals; the other
    // new names are types and carry no identity.
    // **81 -> 82 is the same event, on `./commands`:** the command outbox
    // (`specs/176-command-hooks-outbox/` P3) published `PermanentOutboxFailure`.
    // **82 -> 83 is the same event, on `./kernel`:** issue #185 published
    // `configuredAdminBaseUrl`, the one reader of the platform-owned
    // `ADMIN_BASE_URL`.
    // **83 -> 84 is the same event, on `./kernel`:** issue #1096 published
    // `subscribeWhenReady`, how a cross-process cache subscriber waits out the
    // ioredis handshake; `HandshakeAwareSubscriber` is a type and carries no
    // identity.
    // **84 -> 94 is the same event, on `./commands`:** command middleware
    // (`specs/189-command-middleware/` P1) published `CommandRefusedError`,
    // `currentCommandMiddlewareOrigin` and the eight composition refusals; the
    // handler and outcome shapes are types and carry no identity.
    // **94 -> 95 is the same event, on `./kernel`:** side-table extensions
    // (`specs/187-side-table-extensions/` B1) published `lazyEntityExtensionReads`,
    // how a host read port holds `entityExtensionReads`; `EntityExtensionReads`
    // and `EntityExtensionLoaderEntry` are types and carry no identity.
    // **95 -> 96 is the same event, on `./kernel`:** admin form extensions
    // (`specs/193-admin-form-extensions/` WP-B) published `fieldSlotHook`, the
    // helper a slot module builds its `beforeCommit` hooks with; the field-set,
    // writer, projection and format registration shapes are types and carry no
    // identity.
    // **96 -> 97 is the same event, on `./tenancy`:** the record merge
    // (`specs/192-organization-merge/`) published `mergeWriteRefusal`, what a
    // host module asks before a write naming a merging or merged record; the
    // `RecordMergeService` it added to `./kernel` is a type and carries no
    // identity.
    // **97 -> 98 is the same event, on `./tenancy`:** the merge reference guard
    // (`specs/192-organization-merge/` FR-047) published `assertMergeWritable`,
    // what a module's own SQL asks before setting a declared reference.
    // **98 -> 99 is the same event, on `./kernel`:** admin form extensions
    // (`specs/193-admin-form-extensions/` D-300.59, `field-slots.md` §4)
    // published `fieldSlotInputInvalid`, what a slot hook's `write` refuses a
    // cross-key invariant with.
    // **99 -> 113 is the same event, on `./kernel`:** declared policy points
    // (`specs/188-policy-points/` WP-A) published `currentPolicyParticipant`,
    // `PolicyEvaluationError`, `PolicyParticipantWriteError` and the eleven
    // composition refusals; the point options, participant entry, context,
    // evaluator, evaluation and trace shapes are types and carry no identity.
    // **113 -> 114 is the same event, on `./commands`:** declared erasures passing
    // catch-all admission (`specs/189-command-middleware/` D-296.11) published
    // `isCommandAdmissionRefusal`, what the retention sweep logs a held erasure by.
    // **114 -> 115 is the same event, on `./commands`:** erasure grants
    // (`specs/189-command-middleware/` D-296.12) published
    // `ErasureGrantCompositionError`, what a module asking for an undeclared or
    // a foreign erasure's grant meets at boot; `ErasureGrant` is a type and
    // carries no identity.
    // **115 -> 116 is the same event, on `./commands`:** buyer-self-service
    // grants (`specs/189-command-middleware/` D-296.14) published
    // `BuyerSelfServiceGrantCompositionError`, what a module asking for an
    // undeclared or a foreign action's grant meets at boot;
    // `BuyerSelfServiceGrant` is a type and carries no identity.
    // **116 -> 117 is the same event, on `./commands`:** buyer-self-service call
    // grants (`specs/189-command-middleware/` D-296.15) published
    // `BuyerSelfServiceCallGrantCompositionError`, what a module declaring or
    // asking for a call it may not make, or an owner checking an action it does
    // not own, meets at boot; `BuyerSelfServiceCallGrant` is a contracts type
    // and carries no identity.
    // **117 -> 128 is the same event, on `./kernel`:** encrypted values carry a
    // key id, and every module storing ciphertext re-encrypts under the current
    // key, so the barrel published `EncryptionKeyRing`, `EncryptionKeyUnknown`,
    // `EncryptionKeyInvalid`, `ENCRYPTION_KEY_ID_RE`, `parseEncryptionKeyList`,
    // `unreadableReason`, `reencryptInBatches`, `parseReencryptionArgs`,
    // `formatReencryptionReport`, `reencryptionHelp` and
    // `reencryptSecretSettings`; the ciphertext, counts, report and option
    // shapes are types and carry no identity.
    //
    // **128 -> 132 is the same event, on `./kernel` and `./http`:** every
    // `/api/v1/admin/*` route carries an admin guard or the server does not
    // start. `./kernel` published `markAdminGuard`, `isAdminGuard`,
    // `deferRequireAdmin` and `deferRequireAdminAny`, and `./http` published
    // `AdminRouteWithoutGuardError`, what such a registration throws. Measured,
    // not computed: the sum moved by four.
    // **132 -> 133 is the same event, on `./kernel`:** a secret setting value is
    // bound to where it is stored, so the barrel published
    // `createSecretValueSealer`, which seals several locations under one key
    // check; `SecretValueLocation` and `SecretValueSealer` are types and carry
    // no identity. Measured, not computed.
    // **133 -> 135 is the same event, on `./kernel`:** spec 206 (WP-2) — `_i18n`
    // resolves translations against the enabled languages and the request's
    // path, so the barrel published `registerTranslationLanguageProvider` and
    // `currentRequestMeta`; `TranslationLanguageProvider` is a type and carries
    // no identity. Measured, not computed.
    // **135 -> 136 is the same event, on `./kernel`:** spec 206 (WP-6) — the
    // palette and global search answer in every enabled language, so the barrel
    // published `isEnabledTranslationLanguage`, the bundle route's rule for a
    // `?language=` code. Measured, not computed.
    // **136 -> 137 is the same event, on `./kernel`:** issue #2457 — e-mails,
    // pushes and document labels composed outside a request follow every
    // enabled language, so the barrel published `messageLanguageOf`. Measured,
    // not computed.
    // **137 -> 139 is the same event, on `./commands`:** issues #2672 and #1961
    // — the caller's code is the audit entry's own column and the helper that
    // sets it is the platform's, so the barrel published `withCallerOptions`
    // and `assertCallerSource`; `CallerOptions` is a type and carries no
    // identity. Measured, not computed.
    // **139 -> 140 is the same event, on `./kernel`:** issue #2605 — reserved
    // organization role names cover every enabled language, so the barrel
    // published `enabledTranslationLanguages`. Measured, not computed.
    // **140 -> 142 is the same event, on `./kernel`:** issue #3206 — the address links to a
    // channel's shop start with has one reader, so the barrel published
    // `createStorefrontAddressResolver` and `storefrontAddressFor`. Measured, not computed.
    // **142 -> 143 is the same event, on `./kernel`:** issue #3397 — a route authorised by a
    // token runs as nobody through one hook, so the barrel published `runAsAnonymous`.
    // Measured, not computed.
    // **143 -> 144 is the same event, on `./kernel`:** issue #3121 — `payments` and `shipments` send
    // the shop's office copies of their e-mails in one way, so the barrel published
    // `sendOfficeEmailCopies`; `OfficeEmailCopies` is a type and carries no identity. Measured,
    // not computed.
    // **144 -> 146 is the same event, on `./kernel`:** issue #1031 — a record's history with the
    // values its module kept is read in one place, so the barrel published `readRecordHistory` and
    // `withoutCustomFields`; the other names are types and carry no identity. Measured, not computed.
    // **146 -> 148 is the same event, on `./kernel`:** issue #3627 — a second module keeps the values
    // of a change, so the barrel published `changedRecordValues` and `recordedNamesOnly`. Measured,
    // not computed.
    // **148 -> 149 is the same event, on `./kernel`:** issue #3915 — the owner of a port asks whose erasure
    // pass calls it, so the barrel published `erasureCaller`; `ErasureCaller` is a type and carries no
    // identity. Measured, not computed.
    //
    // It is summed over the **five published** subpaths and not over every
    // comparison, which is what preserves that provenance: no host-internal
    // subpath was in the superseded measurement at all, so folding one in would
    // leave a number whose only remaining meaning is "whatever the tree adds up
    // to today". Their coverage is asserted below, by name.
    const published = new Set(['kernel', 'http', 'tenancy', 'commands', 'events']);
    const total = comparisons
      .filter((entry) => published.has(entry.subpath))
      .reduce((sum, entry) => sum + entry.shared.length, 0);
    expect(total).toBe(149);
  });

  /**
   * The host-internal half, and the reason it is asserted **before** anything
   * moves (`specs/115-lifecycle-container-move/` Phase 2 step 4; R5.6).
   *
   * `./lifecycle` exists so that Phases 3–5 can move the manifest registry, the
   * divergence parser and the five command bodies behind it. Each of those moves
   * gives a value a second potential spelling, and a duplicated module-scope
   * value fails **silently** — the second copy is simply empty. That has happened
   * twice in this repository's packaging batches; the second time an off-state
   * test registered a synthetic carrier into a second, empty
   * `ShippingAdapterRegistry`, the shipment path took its "no carrier
   * configured" branch, reported success, and a switched-off module read as
   * present in the very file that exists to refuse that.
   *
   * `check:singleton-identity` does not reach any of this — its subject is
   * *module* packages, and its first conjunct is false for the application by
   * construction — so this is the whole guard. Proving the two spellings are one
   * object now is what makes the later phases safe to do at all.
   *
   * Named rather than counted, for the reason the `blog` six are: a count passes
   * just as happily over a population that has quietly shrunk to the harmless
   * members.
   */
  it('shares the identity-bearing values the operator half is built on', () => {
    const shared = new Set(
      comparisons.flatMap((entry) => entry.shared.map((name) => `${entry.subpath}: ${name}`)),
    );
    for (const symbol of [
      // The one name the operator half still has two spellings of, and it is an
      // error class: `registered-manifests.ts` re-exports it, so a caller may
      // hold it at the application path or at the subpath. A second class makes
      // every `instanceof` false and turns the refusal that names a module whose
      // manifest path is missing into an undifferentiated internal failure.
      'lifecycle: ManifestPathMissingError',
      // **Three `lifecycle:` symbols stood beside it and left with Phase 7, and
      // the removal is this guard reporting success rather than being relaxed.**
      // `LifecycleError` (whose `kind` all five `module:*` commands map to
      // `contracts/cli-commands.md` §C-1's exit codes), `ModuleLifecycleOrchestrator`
      // (the one writer of `module_registrations` and the holder of the lock) and
      // `ModuleGatingGraph` (installed once per process by `installGatingGraph`)
      // were named here because Phases 3–5 were about to move code behind a
      // subpath while nine re-export shims still spelled the same files at their
      // old paths, and a duplicated module-scope value fails silently. Phase 7
      // deleted those shims, so each of the three now has exactly one spelling
      // and there is no comparison for a name of theirs to be the subject of.
      // Naming one here would assert that a comparison happened when none did;
      // a second application reach to any of them puts its file back into side
      // two and re-opens the question in the same run.
      //
      // Module-scoped, in `kernel/lifecycle/`, and published on `./composition`
      // rather than here — which is why the plan named it in this list and why
      // it took the probe's second derivation to reach it: nothing compared it
      // before. Its second copy subscribes to no `b2b:module:state-changed`
      // message, so every gate reading it answers from a cache that never
      // refreshes — the shape that let a deactivated module keep consuming its
      // queue.
      'composition: registryCache',
    ]) {
      expect(shared.has(symbol), `${symbol} is not shared`).toBe(true);
    }
  });
});

/**
 * The two consequences, measured as consequences rather than as identity.
 *
 * Object identity implies both, so these could be called redundant. They are
 * here because neither was *derived* from an identity comparison when it was
 * found — the 500s came first, and the ORM refusal came from a boot log — and
 * because they are the two sentences a reader of a future regression will
 * recognise. See `test/helpers/platform-cross-boundary-probe.ts`.
 */
describe('a value crosses the two specifier shapes intact', () => {
  const result = spawnProbe<CrossBoundaryResult>(CROSS_BOUNDARY_PROBE);

  it('`instanceof HttpError` holds in both directions', () => {
    // `http/error-envelope.ts` and `http/interceptors/dispatch.ts` both ask
    // this of every thrown value. It was measured `false` while the package was
    // a second copy, which rendered a packaged module's every 404 and 409 as a
    // 500 — no type error, no log line, no failing test.
    expect(result.packageThrowIsApplicationError).toBe(true);
    // The other direction, because a one-way test also passes when the two
    // classes are unrelated and the check happens to be vacuous.
    expect(result.applicationThrowIsPackageError).toBe(true);
  });

  it('`SalesChannel` is one entity class, and discovery accepts it', () => {
    expect(result.oneSalesChannelClass).toBe(true);
    // `MetadataStorage.metadata` is `globalThis['mikro-orm-metadata']` under an
    // unversioned key, so two classes of one name land in one registry and
    // discovery throws `Duplicate entity names are not allowed: SalesChannel`
    // (D-160.6). One class arrives once and is discovered.
    expect(result.discovered).toEqual(['SalesChannel']);
  });
});
