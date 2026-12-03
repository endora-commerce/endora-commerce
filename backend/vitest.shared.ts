// Backend test options shared by the two configs that run this suite:
// `vitest.config.ts` (complete: unit + contract + integration, needs Postgres,
// Redis and Meilisearch) and `vitest.unit.config.ts` (fast: unit only, needs
// nothing). One source, so a timeout or a pool setting cannot drift between the
// run a developer does and the run CI does.

import { mergeConfig, type ViteUserConfig as UserConfig } from 'vitest/config';

import { RunCompletenessReporter } from './test/run-completeness.js';

const isCi = process.env['CI'] === 'true' || process.env['CI'] === '1';

/** Whatever a vitest config may put under `test.reporters`. */
type Reporters = NonNullable<NonNullable<UserConfig['test']>['reporters']>;

/**
 * A reporter list with each **name** appearing once, in the order it first did.
 *
 * The union is over names and over nothing else. A reporter *instance* is a
 * distinct listener by construction — two of them are two objects — so they are
 * all kept, which is what makes {@link RunCompletenessReporter} survive
 * {@link mergeBackendConfig} rather than depend on where it sits in the list.
 */
export function unionReporters(reporters: Reporters): Reporters {
  if (!Array.isArray(reporters)) return reporters;

  const seen = new Set<string>();
  const union: unknown[] = [];
  for (const entry of reporters as readonly unknown[]) {
    if (typeof entry === 'string') {
      if (seen.has(entry)) continue;
      seen.add(entry);
    }
    union.push(entry);
  }
  return union as Reporters;
}

/**
 * The backend's merge of the repository-wide base config. It differs from
 * `mergeConfig` in exactly one place: **reporters compose as a union, not as a
 * concatenation.**
 *
 * Vite's `mergeConfig` concatenates arrays. For `include`, `exclude` and
 * `setupFiles` that is the right algebra — each contributor adds to a list. For
 * `reporters` it is the wrong one: the list is a set of listeners, and a name
 * appearing twice is a second listener printing every line a second time.
 * `vitest.config.base.ts` contributes `['default', 'junit']` under CI and
 * {@link backendTestOptions} contributes `['default', <completeness>]`, so what
 * a CI shard actually ran was `['default', 'junit', 'default', <completeness>]`
 * and every line of its log appeared twice.
 *
 * The cost is not cosmetic. GitLab stops collecting a job's output at 4 MB and
 * vitest prints its failure summary **last**, so a doubled log that crosses the
 * limit takes the summary with it. Shard 2 of pipeline 11478 and shard 3 of
 * 13573 both ended in `Job's log exceeded limit of 4194304 bytes` and named no
 * failing test; under D-198 no merge-request pipeline creates `test:backend` at
 * all, so the nightly is the only place the complete suite runs and that log is
 * the only record it leaves. Halving the reporter's output is half the repair.
 * The other half is the junit report `test:backend` now uploads as an artifact,
 * which survives the log entirely.
 *
 * Two things this does not do. It does not make a shard's log *small* — on a
 * measured 293-file shard the reporter is a minority of it, and the largest
 * single contributor is the `tenant.escape_hatch` audit line each booting file
 * emits once per module, which is a separate judgement with a different owner.
 * And it does not decide the reporter set: the base's entries keep their places
 * and the backend's additions follow, so a reporter added to either file still
 * arrives.
 *
 * `backend/test/unit/harness/vitest-reporters.test.ts` holds both halves.
 */
export function mergeBackendConfig(base: UserConfig, override: UserConfig): UserConfig {
  const merged = mergeConfig(base, override) as UserConfig;
  const test = merged.test;
  if (test === undefined) return merged;

  const { reporters } = test;
  if (reporters === undefined) return merged;

  return { ...merged, test: { ...test, reporters: unionReporters(reporters) } };
}

/**
 * The transform every backend config applies: legacy decorators, everywhere
 * (`specs/190-overlay-full-modules/` #1850).
 *
 * Vite 8 transpiles through Oxc, which takes `experimentalDecorators` from the
 * tsconfig that *includes* a file (`packages/platform/vitest.config.ts` met the
 * same thing). `src/apps/**` was excluded from `tsconfig.json` and included by
 * `tsconfig.apps.json` (issue #1847), which no lookup finds — so an overlay
 * module's entity, the first decorated file under `src/apps/` and the one an
 * overlay module that owns a table is made of, reached Node with its decorator
 * untransformed and failed as `SyntaxError: Invalid or unexpected token`. Every
 * other file's tsconfig already says `experimentalDecorators: true`
 * (`tsconfig.base.json`), so this changes nothing for them. `tsx` met the same
 * gap and failed differently: it applies `tsconfig.json` only to the files that
 * configuration includes, so every `tsx` entry point run with a `DEPLOYMENT`
 * lowered the overlay decorators with standard semantics and died in `initOrm`
 * (issue #2198). Since D-303 `tsconfig.json` includes `src/apps/**` again and
 * the core type-check program that leaves it out is `tsconfig.core.json`; the
 * transform stays, so a test's decorators do not hang on which tsconfig a
 * lookup finds.
 */
export const BACKEND_TRANSFORM = {
  oxc: { decorator: { legacy: true } },
} as const satisfies UserConfig;

/**
 * The contracts package's **built** output is loaded by node, once, and not by
 * vite-node once per test file (issue #199).
 *
 * The measurement below was taken under vitest 2, whose module runner was
 * `vite-node` and whose `singleFork` shared one process across every file. Vitest
 * 4 replaced `vite-node` with Vite's module runner and runs each file of this
 * suite in a fork of its own (see `maxWorkers` below), so the accumulation it
 * describes can no longer build up across files; the rule still spares every
 * file a transform of the barrel, and `server.deps.external` keeps its meaning.
 *
 * `shouldExternalize` in `vite-node` asks one question: does the resolved id
 * contain `/node_modules/`? A workspace package does not — pnpm links it and
 * vite resolves the link, so `@endora-commerce/contracts` arrives as
 * `<repo>/packages/contracts/dist/index.js` and is **inlined**: transformed,
 * cached in the vite module graph, and re-evaluated for every test file that
 * imports it. Measured on this repository, in the fork the whole suite shares:
 *
 *   - one evaluation of `@endora-commerce/contracts` retains **111 MB** — 1 384
 *     exports, almost all of them Zod schemas, 672 454 closures and 19 774
 *     property backing stores;
 *   - across twelve test files it was evaluated **ten** times;
 *   - at the moment the fork died of its 2 GB old-space cap, **6.4 of those
 *     copies were still reachable** — 71% of a 1 037 MB live set, counted four
 *     independent ways in a heap snapshot (`ZodString` 19 841/3 099, `ZodNumber`
 *     10 689/1 674, and Zod v4's `runChecks` / `handleCanaryResult` closures
 *     20 350/3 203 each).
 *
 * With the rule below, the same 120 files that died at 2 011 MB run to
 * completion, and collection drops from 50.8 s to 26.5 s over thirty files.
 *
 * **It names one package rather than `packages/*`, and that is a measurement
 * rather than caution.** `@endora-commerce/platform` owns process-wide
 * registries; externalizing it gives the whole shard one of each while vitest
 * goes on re-evaluating every module that registers into them once per test
 * file. Over 32 files importing `pim_ergonode`'s entities,
 * `tenantClassifications()` then holds 32 entries per class instead of one and
 * `test/unit/pim_ergonode/tenant-classification.test.ts` failed ten times.
 * Nothing about issue #199 needs that, and changing what a registry contains
 * for a whole run is a bigger decision than this one. The other four packages
 * are untouched because nothing measured them.
 *
 * **The witness is in the past tense on purpose, and re-measuring needs a new
 * one.** Under D-257 that file stopped reading the registry and moved to
 * `packages/modules/pim_ergonode/src/backend/entities/tenant-classification.test.ts`,
 * where it runs under the package's own vitest and not under this rule at all.
 * The measurement stands as a measurement; what no longer exists is the file
 * that would red if the rule were widened, so anyone widening it must pick a
 * witness out of the callers that remain
 * (`git grep -l 'tenantClassifications()' -- test`) and measure again rather
 * than cite this paragraph.
 * `test/unit/harness/workspace-package-externalization.test.ts` holds the scope
 * in both directions.
 *
 * Two things it does **not** do. It matches `dist` only, so a test that reads
 * the package's `src` as text is untouched; and an externalized module cannot
 * be `vi.mock`ed — no test in this suite mocks an `@endora-commerce/*`
 * specifier, and one that needs to should mock the seam it reaches rather than
 * the contracts barrel.
 */
const CONTRACTS_DIST = /\/packages\/contracts\/dist\//;

export function backendTestOptions(): NonNullable<UserConfig['test']> {
  return {
    environment: 'node',
    server: { deps: { external: [CONTRACTS_DIST] } },
    setupFiles: [
      // First, so `DATABASE_URL` and `REDIS_URL` name this worker's own
      // database and Redis index before anything else is imported. A no-op on
      // a one-worker run and on a run with no services. See test/test-workers.ts.
      './test/worker-services-setup.ts',
      './test/tenancy-setup.ts',
      // Issue #199 — the fork reports how close it is to its own heap limit
      // before it dies of it. See test/heap-headroom.ts.
      './test/heap-headroom-setup.ts',
      // `global-setup.ts` pins the generable secrets once, in the parent process,
      // and 36 files in this suite then overwrite one unconditionally while 38
      // delete it. Re-asserted per test file here; the measurements and the
      // reason this is not 74 edits are in test/pinned-secrets-setup.ts.
      './test/pinned-secrets-setup.ts',
      // Issue #315 — macOS's temp directory is reached through a symlink, and
      // a script spawned from it fails its own main guard. See
      // test/realpath-tmpdir-setup.ts.
      './test/realpath-tmpdir-setup.ts',
    ],
    // Forces DATABASE_URL → b2b_test, auto-creates the DB on first run, and
    // applies migrations — unless the run declared BACKEND_TEST_SERVICES=none,
    // in which case it applies the deterministic env keys and stops. Runs once
    // in the parent process before any worker fork; workers inherit the env.
    // See test/global-setup.ts.
    globalSetup: ['./test/global-setup.ts'],
    // One worker here, and the complete suite's `vitest.config.ts` widens it.
    // Files that share one Postgres database race on truncate+seed, so they
    // can only run side by side when each worker has a database of its own —
    // which `test/global-setup.ts` provisions for the complete suite, sized by
    // `test/test-workers.ts`. The release-gate config keeps this default and
    // the fast unit config sets its own.
    //
    // This was `poolOptions.forks.singleFork: true` until vitest 4 removed it,
    // and there is no exact successor. Under vitest 2 it meant **one** fork for
    // the whole run, with every inlined module re-evaluated per file. Vitest 4
    // offers two halves of that and not the whole: `isolate: false` keeps one
    // fork but also keeps its module graph — nothing is re-evaluated between
    // files, and a `vi.mock` registered by one file stays registered for the
    // next — while the default `isolate: true` gives every file a fresh fork. The
    // default is kept, because per-file re-evaluation is what every file here
    // was written against and one fork per file is strictly more isolated than
    // it. The price is a cold start per file: measured over
    // `test/contract/carts`, 185 s under vitest 2 against 265 s here.
    pool: 'forks',
    maxWorkers: 1,
    // `--expose-gc` is what makes `test/integration/kernel/heap-ceiling.test.ts`
    // possible: a post-GC `heapUsed` reading separates live data from
    // garbage, and without a forced GC the number is noise. It lives here
    // rather than in the `test` script so a targeted run, a CI shard and an
    // IDE run all measure the same thing. V8 exposes the function; it does
    // not change how the heap is managed.
    execArgv: ['--expose-gc'],
    fileParallelism: false,
    hookTimeout: 30_000,
    testTimeout: 30_000,
    // Issue #199 — a run that did not execute every file it was given says so,
    // by name. See test/run-completeness.ts. Registered as an instance rather
    // than a module path so nothing has to resolve it.
    //
    // **This list is united with the base one, not appended to it** — see
    // `mergeBackendConfig` above, which is how the three backend configs
    // compose. Naming `default` here is therefore a statement of what the
    // backend runs and not a second copy of what the base already said: it does
    // not drop the base's `junit` and it does not print the run twice. It did
    // until this was repaired, and the pair of `default`s is why every line of a
    // shard's log appeared twice — which is why shard 2 of pipeline 11478 and
    // shard 3 of 13573 hit GitLab's 4 MB log limit and stopped being readable.
    //
    // The CI branch below used to set `reporters: ['default']` and
    // `outputFile: undefined` under a comment saying junit is off on a shard.
    // Both were inert for the same reason — `mergeConfig` concatenates the
    // first and skips a nullish override outright — and the CI log settles it:
    // `JUNIT report written to …/test-results.junit.xml` appears in every shard
    // of 11478. Removing them changes nothing at runtime and is what let this
    // file be type-checked at all: it was outside `tsconfig.json`'s `include`
    // until issue #421, so `outputFile: undefined` had never been held to
    // `exactOptionalPropertyTypes` until a test imported this function.
    reporters: ['default', new RunCompletenessReporter()],
    ...(isCi
      ? {
          teardownTimeout: 60_000,
        }
      : {}),
  };
}
