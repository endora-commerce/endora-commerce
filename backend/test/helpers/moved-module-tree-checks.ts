import { expect } from 'vitest';

import { spawnConcurrency } from './bounded-pool.js';
import type { CheckRequest, EndoraSpecifierResolution } from './moved-module-tree-fixture.js';

/**
 * The checks the moved-module-tree proofs spawn, shared by the three files that
 * spawn them — one per fixture tree, so the suite's workers run them side by
 * side (issue #215; feature 080, T040a):
 *
 *   * `test/unit/scripts/moved-module-tree.test.ts` — the **moved** tree and its
 *     agreeing-registry control;
 *   * `test/unit/scripts/moved-module-tree-split.test.ts` — the **made-up split**
 *     tree, a few small modules placed by hand in both roots, and the same tree
 *     with one module's `package.json` withheld;
 *   * `test/unit/scripts/moved-module-tree-whole.test.ts` — the checks whose
 *     passing verdict needs this repository's **whole** tree, over a copy of it
 *     with the same made-up modules added in both roots.
 *
 * `check-inventory.test.ts` reads this list's membership out of this file and
 * the three above (its `script: '…'` spelling), which is why a check spawned
 * outside the list is spelled through {@link extra}.
 */

export interface MovedTreeCheck {
  readonly script: string;
  readonly args: readonly string[];
  readonly prefix: string;
}

export const CHECKS: readonly MovedTreeCheck[] = [
  {
    script: 'check-action-route-permissions.ts',
    args: [],
    prefix: '[action-route-permissions]',
  },
  // `specs/094-translation-boundary/`. Its walk visits each registered module's
  // **own directory** rather than its source files, which makes the residue
  // shape sharper here than for a file walk: over a moved tree the index still
  // answers for every module and the directories are simply not there, so a
  // check that asked "did the walk read anything?" would find the one module the
  // fixture keeps, read its bundles, and report a clean tree with 68 modules
  // unjudged. The floor is per module and refuses instead.
  // `specs/096-page-builder-block-ownership/`. Its module half is every module's
  // own sources, and over a moved tree the walk comes back with the
  // page-builder family alone — three packages, several hundred files, none of
  // them a module's. That is issue #215's exact shape: `files.length === 0` is
  // false, the renderer-map sites are all still there, and the check would
  // report a clean tree with 71 modules unjudged. The floor is per module and
  // refuses first, before a finding count can be printed.
  { script: 'check-block-names.ts', args: [], prefix: '[block-names]' },
  { script: 'check-bundle-pairing.ts', args: [], prefix: '[bundle-pairing]' },
  // Issue #1451. `check:bundle-pairing`'s walk — each registered module's own
  // directory, its English bundle read there — so the residue shape is the same:
  // over a moved tree the index still answers for every module and none of the
  // directories is there, and a check asking "did I read a bundle?" would judge
  // whatever the fixture keeps and print a clean line. The floor refuses first.
  { script: 'check-text-budget.ts', args: [], prefix: '[text-budget]' },
  // Issue #3432. `check:action-route-permissions`' walk of route registrations: over a moved
  // tree the platform's own routes are still there, so a check asking "did I read a route?"
  // would judge a handful and print a clean line. The floor is per module and refuses first.
  { script: 'check-route-requests.ts', args: [], prefix: '[route-requests]' },
  // `specs/110-instance-repository/` T129b (owner ruling D-219). Its render walk
  // is `layout.moduleWalkRoots` plus the non-module packages that declare
  // `./tailwind.css` plus the admin's own roots — so over a moved tree it comes
  // back with the kit, the shell, the page-builder family and the admin project,
  // several hundred files, none of them a module's. That is issue #215's exact
  // shape and it is worse here than a clean-line-over-nothing: those residual
  // files render the vocabulary too, so a check asking *"did I read anything?"*
  // would find most definitions rendered and print `findings=0` over 71
  // unjudged modules. The floor is per module and refuses first.
  { script: 'check-class-vocabulary.ts', args: [], prefix: '[class-vocabulary]' },
  // `specs/100-module-owned-documentation/`. Its module walk is
  // `check:bundle-pairing`'s — each registered module's own directory — so the
  // residue shape is the same: over a moved tree the index still registers 71
  // modules, none of their directories is there, and the documentation tree is
  // untouched, so a check asking "did I read any page?" would read all 77, find
  // every one of them attributed and reachable, and print a clean line over a
  // platform whose modules it could not see.
  { script: 'check-module-docs.ts', args: [], prefix: '[module-docs]' },
  // `specs/094-translation-boundary/`. An ordinary module file walk, and it is
  // the shape #215 was written about: `backend/src` without the module tree is
  // a few per cent of the literals, all of them the platform's own and every one
  // of them English, so a walk that asked "did I read anything?" would classify
  // that residue, find no Polish in it and print a clean line over 68 unjudged
  // modules.
  { script: 'check-default-language-prose.ts', args: [], prefix: '[default-language-prose]' },
  // `specs/113-module-owned-demo-data/` FR-016. Its walk visits each registered
  // module's **own directory** — `check:bundle-pairing`'s shape — and the
  // residue here is the sharpest of the family, because the check's *own*
  // subject is legitimately zero: no module ships a demo asset today, so
  // `sites=0` is the invariant rather than a blind run and cannot carry the
  // floor. Over a moved tree the index still answers for every module, none of
  // the directories is there, and a check that asked "did I find any asset?"
  // would print exactly the number it prints on a healthy tree. The floor is
  // per module and refuses first.
  { script: 'check-demo-data-budget.ts', args: [], prefix: '[demo-data-budget]' },
  { script: 'check-channel-resolution.ts', args: ['--enforce'], prefix: '[channel-resolution]' },
  { script: 'check-command-coverage.ts', args: ['--strict'], prefix: '[command-coverage]' },
  { script: 'check-container-imports.ts', args: [], prefix: '[container-imports]' },
  // Issue #2745. Its walk is each registered module's own directory, and the
  // residue shape is #215's: over a moved tree the platform-resident lifecycle
  // module is still there with files to read, so a check asking "did I judge an
  // import?" would print a clean line over modules it never opened. The floor
  // is per module and refuses first.
  { script: 'check-module-layers.ts', args: [], prefix: '[module-layers]' },
  // Issue #1866. Its walk is the whole source tree — `src`, the platform's and
  // every module package's — so over a moved tree the platform's own entities
  // still give it hundreds of files with legal imports in them, and a check
  // that asked "did I read anything?" would print a clean line over modules it
  // never opened. The floor is per module and refuses first.
  { script: 'check-entity-decorators.ts', args: [], prefix: '[entity-decorators]' },
  // Feature 175. Its walk is each registered module's own directory — the
  // manifest a host declares its custom-field writes in, and the route sources
  // those declarations are held to. Over a moved tree the index still registers
  // every module and none of their directories is there, so a check that asked
  // "did I read a declaration?" would find none, report every entity type
  // undeclared and send its reader after nine host modules that are fine.
  // The floor is per module and refuses first.
  { script: 'check-custom-field-writes.ts', args: [], prefix: '[custom-field-writes]' },
  {
    script: 'check-entity-tenant-classification.ts',
    args: [],
    prefix: '[tenant-classification]',
  },
  { script: 'check-entry-presence.ts', args: [], prefix: '[entry-presence]' },
  // Feature 080, T010. The trap here is the *other* direction from
  // `check-lock-claims`': this check was loud over a residue rather than green,
  // and loud was mistaken for right. Emptying any one of the eighteen routed
  // modules' bundles produces between 2 and 41 "untranslated" codes — an
  // instruction to write sentences that already exist somewhere in the tree.
  // The fixture keeps `blog`'s bundle precisely so the pre-existing guard ("the
  // walk read no errors.* key") is green and the floor is what refuses.
  { script: 'check-error-translations.ts', args: [], prefix: '[error-translations]' },
  { script: 'check-entity-null-comparisons.ts', args: [], prefix: '[entity-null-comparisons]' },
  { script: 'check-entry-scope.ts', args: [], prefix: '[entry-scope]' },
  { script: 'check-query-builder-scope.ts', args: [], prefix: '[query-builder-scope]' },
  { script: 'check-kernel-boundary.ts', args: [], prefix: '[kernel-boundary]' },
  // `specs/192-organization-merge/` FR-045. Its population is every
  // `@Entity()` class under the module roots: over a moved tree only the
  // platform's entities remain, every module's declarations still arrive
  // through the index, and a check asking "is every reference I read
  // declared?" would answer yes. The floor is per module and refuses first.
  { script: 'check-merge-participation.ts', args: [], prefix: '[merge-participation]' },
  // Issue #216. Only *part* of its population is the module tree — the
  // manifests; its ledger shards and the checks' own ledgers live under
  // `scripts/`, which a module move does not touch. That is what makes it the
  // trap this file exists for: ~56 artefacts survive the move, so
  // `files.length === 0` is green, the regenerated index still answers for 65
  // modules, so the locked set is complete, and the check would read half the
  // manifests and print `violations=0`.
  { script: 'check-lock-claims.ts', args: [], prefix: '[lock-claims]' },
  { script: 'check-module-boundary.ts', args: [], prefix: '[module-boundary]' },
  { script: 'check-port-catches.ts', args: [], prefix: '[port-catches]' },
  { script: 'check-port-dependencies.ts', args: [], prefix: '[port-deps]' },
  { script: 'check-port-shape.ts', args: [], prefix: '[port-shape]' },
  { script: 'check-platform-surface.ts', args: [], prefix: '[platform-surface]' },
  // Its module-population floor is the ordinary one, but the floor that
  // actually protects it is the *second* one — no queue name resolved at all —
  // and a moved module tree is exactly the input that empties it: all 50 of the
  // resolved names in this tree are declared inside a module.
  { script: 'check-queue-names.ts', args: [], prefix: '[queue-names]' },
  { script: 'check-subscribe-seam.ts', args: [], prefix: '[subscribe-seam]' },
  { script: 'check-transaction-context.ts', args: [], prefix: '[transaction-context]' },
  // Feature 080, T061. Its population is *two* — the module walk it shares with
  // every check above, and a consumer walk over the whole application member —
  // so a moved module tree leaves it plenty of files and the floor is what
  // refuses. Over the split tree it must pass rather than merely survive: the
  // packages it derives its subject from are exactly the ones the split fixture
  // relocates, so a check that only knew `backend/src/modules` would report a
  // clean tree with no subject at all.
  //
  // **T061a gives it a third population that straddles both roots**, which is
  // what makes it worth more here than a check with one walk: the chain-parent
  // signal names `Invoice` out of a package and `Order` out of the application
  // tree, and reconciles each against the `@Entity()` declaration the walk found
  // for it. A walk that lost either root leaves a parent named and unresolved —
  // a `short-walk` refusal — which is #215 arriving through a door no module-id
  // floor covers, since both trees still hand it thousands of files.
  { script: 'check-singleton-identity.ts', args: [], prefix: '[singleton-identity]' },
  // Feature 111, Phase 4. Its floor was never in doubt — it delegates to
  // `refuseVacuousModulePopulation` before either addend of its union — and what
  // kept it out of this list was this fixture: its first vacuous condition is
  // *"the walk opened no test file under `backend/test/`"*, which every backend
  // here satisfied until FR-006 staged that tree, and giving it one used to red
  // `check-singleton-identity` for the anchor FR-001 has since corrected. Both
  // are gone, so it joins the list rather than keeping a block of its own: what
  // it was waiting for is exactly what the two phases added.
  { script: 'check-test-ownership.ts', args: [], prefix: '[test-ownership]' },
];

/**
 * The checks whose **passing** verdict is a statement about this repository's
 * whole tree, with the reason, and which the made-up split tree therefore
 * cannot carry without editing the instrument it spawns.
 *
 * Each still meets the made-up tree where that tree can answer: its half-moved
 * proof runs there, because every check's module-population floor fires before
 * anything below it reads a ledger or a non-module population. Only the "reads
 * both roots and passes" half runs over the whole tree, with the same made-up
 * modules added in both roots so that tree is a real split as well.
 *
 * Measured over the made-up split tree on 2026-12-27, which is where each
 * reason's exit code comes from.
 */
export const NEEDS_THE_WHOLE_TREE: Readonly<Record<string, string>> = {
  'check-action-route-permissions.ts':
    'its two-way ACTION_PERMISSION_DISAGREEMENTS ledger names palette actions of modules ' +
    'this repository ships, so over the made-up tree every entry reads stale (exit 1)',
  'check-block-names.ts':
    'its renderer-map population is the page-builder family of workspace packages, which ' +
    'render the blocks this repository\'s modules declare; without it the check refuses (exit 2)',
  'check-class-vocabulary.ts':
    'its subject is the published design system (the admin kit\'s `./theme.css`) and the ' +
    'admin renders against it; without them the check refuses (exit 2)',
  'check-custom-field-writes.ts':
    'its buyer surfaces are derived from the `custom_fields` module\'s input-surface registry; ' +
    'without that module the check refuses (exit 2)',
  'check-entry-presence.ts':
    'its two-way TIMERS_WITHOUT_PRESENCE / BOOT_HOOKS_WITHOUT_PRESENCE ledgers are keyed on ' +
    'files of modules this repository ships, so over the made-up tree they read stale (exit 1)',
  'check-entry-scope.ts':
    'its two-way NO_SCOPE_NEEDED ledger is keyed on files of modules this repository ships, ' +
    'so over the made-up tree its entries read stale (exit 1)',
  'check-error-translations.ts':
    'it reconciles the contracts\' ERROR_CODES vocabulary with the codes the manifests ' +
    'declare, so over the made-up tree every code this repository raises is undeclared (exit 1)',
  'check-module-boundary.ts':
    'it reconciles its walk with the generated migration registry, which names every ' +
    'migration of the modules this repository ships; over the made-up tree it refuses (exit 2)',
  'check-module-docs.ts':
    'its population is the documentation site\'s module pages and generated sidebar; without ' +
    'the site the check refuses (exit 2)',
  'check-port-catches.ts':
    'its two-way PORT_CATCHES_TO_DRAIN ledger is keyed on files of modules this repository ' +
    'ships, so over the made-up tree its entries read stale (exit 1)',
  'check-port-dependencies.ts':
    'its corroborating derivations (capability families, container resolutions) come from ' +
    'the modules this repository ships; over the made-up tree it refuses (exit 2)',
  'check-port-shape.ts':
    'it holds the ports the contracts package publishes to the modules that register them, ' +
    'so over the made-up tree every published port is unregistered (exit 1 or 2)',
  'check-route-requests.ts':
    'its ledger is keyed on route files of modules this repository ships, so over the made-up ' +
    'tree its entries read stale (exit 1)',
  'check-singleton-identity.ts':
    'its corroborating entities registry and tenant chains come from the modules this ' +
    'repository ships; over the made-up tree it refuses (exit 2)',
  'check-test-ownership.ts':
    'its ledger shards are keyed on test files of modules this repository ships (exit 1 over ' +
    'the made-up tree), and it reads every module directory as a package, so a module in the ' +
    'application tree is short of a package test script (exit 2) — its passing tree is the ' +
    'whole tree without the made-up modules, see that file',
  'check-text-budget.ts':
    'its ledger is keyed on bundle keys of modules this repository ships, so over the made-up ' +
    'tree its entries read stale (exit 1)',
  // Seventeen more would make this list a second copy of `CHECKS`; the rest
  // pass over the made-up tree, which is what keeps them off this one.
};

export const CHECK_REQUESTS: readonly CheckRequest[] = CHECKS.map((check) => ({
  script: check.script,
  args: check.args,
}));

/**
 * A request for a check spawned outside `CHECKS`, by a block of its own.
 *
 * Spelled through this rather than as `{ script: '…' }`, because that spelling
 * is how `check-inventory.test.ts` reads `CHECKS`' membership — and
 * `check-admin-surface` is kept out of it on a measurement, see its block.
 */
export const extra = (script: string): CheckRequest => ({ script });

/**
 * Every spawn these files make is independent of every other — each check reads
 * a fixture nothing writes to — so the hooks spawn them through one bounded pool
 * and the cases read the results back. Each case still asserts on the output of
 * exactly the spawn it used to make itself: the same script, arguments and tree,
 * and a request two cases share is spawned once.
 */
export const SPAWN_CONCURRENCY = spawnConcurrency();

/**
 * A hook's budget is the per-spawn budget the cases carried — 120 s, sized on
 * the slowest member, see the agreeing-registry control — once per round of the
 * pool, so a one-at-a-time run under CI gets exactly what it had.
 */
export function prefetchBudget(spawns: number): number {
  return Math.ceil(spawns / SPAWN_CONCURRENCY) * 120_000 + 120_000;
}

/**
 * Feature 111, Phase 1 — a fixture's first-party packages are the fixture's.
 *
 * The fixture used to borrow this repository's `node_modules` by symlink, and
 * every `@endora-commerce/*` link inside that tree is **relative**
 * (`mod-blog -> ../../../packages/modules/blog`), so following the borrowed
 * symlink re-rooted all of them in the **real checkout**. That is issue #255's
 * failure arriving inside the one instrument whose job is to notice that a
 * module is not where the registry says it is: a fixture that claims to have
 * moved a module while every reader still finds a complete copy at its real
 * address cannot refuse anything.
 */
export function expectNoFirstPartySpecifierEscapes(
  label: string,
  resolutions: readonly EndoraSpecifierResolution[],
): void {
  const named = (verdict: EndoraSpecifierResolution['verdict']): string =>
    resolutions
      .filter((resolution) => resolution.verdict === verdict)
      .map(
        (resolution) => `  ${resolution.specifier} (named by ${resolution.from}) -> ${resolution.target ?? 'nothing'}`,
      )
      .join('\n');
  expect(
    resolutions.filter((resolution) => resolution.verdict === 'escaped'),
    `${label}: a first-party specifier left the fixture and answered another checkout:\n${named('escaped')}`,
  ).toEqual([]);
  expect(
    resolutions.filter((resolution) => resolution.verdict === 'unresolvable'),
    `${label}: the fixture holds these packages and this checkout's backend reaches them, ` +
      `but the fixture resolves neither:\n${named('unresolvable')}`,
  ).toEqual([]);
  // Not a vacuous green: a walk that stopped finding specifiers, or a `held`
  // set that came back empty, would satisfy both assertions above in silence.
  expect(
    resolutions.filter((resolution) => resolution.verdict === 'inside').length,
    `${label}: no first-party specifier resolved at all, so the two assertions above ` +
      'passed over nothing',
  ).toBeGreaterThan(0);
}
