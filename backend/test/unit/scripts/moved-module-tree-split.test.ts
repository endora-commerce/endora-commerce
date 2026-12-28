import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createMadeUpSplitFixture,
  disposeFixtures,
  endoraSpecifierResolutions,
  FIXTURE_DISPOSAL_BUDGET,
  keptModuleSpecifier,
  MADE_UP_MODULES,
  MADE_UP_STRANDED_MODULE,
  madeUpPackageName,
  manifestIndexSpecifiers,
  prefetchChecks,
  type CheckRequest,
  type MovedModuleTreeFixture,
} from '../../helpers/moved-module-tree-fixture.js';
import {
  CHECK_REQUESTS,
  CHECKS,
  expectNoFirstPartySpecifierEscapes,
  NEEDS_THE_WHOLE_TREE,
  prefetchBudget,
  SPAWN_CONCURRENCY,
} from '../../helpers/moved-module-tree-checks.js';

/**
 * Feature 080, T040a — a module tree split across **two roots** is read in full,
 * not in half, over a split of its own.
 *
 * Refusing a moved tree (`moved-module-tree.test.ts`) is not following one. A
 * check's population floor is per module, so a check that walked only one root
 * would refuse every module in the other — and a check that walked "whatever is
 * there" would pass a tree with a module in neither. This file stages both
 * states and holds every check in `CHECKS` to both answers:
 *
 *   * **the split tree** — made-up modules placed by hand, two as workspace
 *     packages under `packages/modules/` and one in the application's own
 *     `backend/src/modules/`, beside the platform-resident `_lifecycle`. Every
 *     check that can reach a verdict here passes, and none refuses a module;
 *   * **the half-moved tree** — the same, with one made-up package's
 *     `package.json` withheld, so nothing declares it, no glob produces it and no
 *     root covers it. Every check exits 2 and names it.
 *
 * The tree used to be a copy of this repository with a pool of real modules
 * relocated back into the application tree. The pool ran dry — all twelve
 * candidates became real packages — and the "split" tree had been a copy of a
 * one-root checkout ever since, proving nothing about a second root. Made-up
 * modules cannot run dry, and a tree this small costs seconds rather than
 * minutes per check.
 *
 * The checks whose passing verdict is a statement about this repository's whole
 * tree — its ledgers, its documentation site, its admin — are listed with their
 * reasons in `NEEDS_THE_WHOLE_TREE`, and pass over a copy of the whole tree with
 * the same made-up modules added in `moved-module-tree-whole.test.ts`. Their
 * half-moved proof still runs here: the module floor fires before anything
 * below it.
 */

const PASSES_HERE: readonly CheckRequest[] = CHECK_REQUESTS.filter(
  (request) => NEEDS_THE_WHOLE_TREE[request.script] === undefined,
);

let split: MovedModuleTreeFixture;
let halfMoved: MovedModuleTreeFixture;

beforeAll(async () => {
  split = createMadeUpSplitFixture();
  halfMoved = createMadeUpSplitFixture({ stranded: true });
  await prefetchChecks(
    [
      { fixture: split, requests: PASSES_HERE },
      { fixture: halfMoved, requests: CHECK_REQUESTS },
    ],
    SPAWN_CONCURRENCY,
  );
}, prefetchBudget(PASSES_HERE.length + CHECK_REQUESTS.length));

afterAll(() => disposeFixtures(split, halfMoved), FIXTURE_DISPOSAL_BUDGET);

describe('a split module tree is read in full, not in half (feature 080, T040a)', () => {
  it('resolves every first-party specifier both split trees name inside themselves', () => {
    expectNoFirstPartySpecifierEscapes('split', endoraSpecifierResolutions(split.root));
    expectNoFirstPartySpecifierEscapes('half-moved', endoraSpecifierResolutions(halfMoved.root));
  }, 120_000);

  for (const check of CHECKS) {
    if (NEEDS_THE_WHOLE_TREE[check.script] === undefined) {
      it(`${check.script} reads both roots and passes`, () => {
        const result = split.run(check.script, check.args);
        expect(result.status, result.output).toBe(0);
        expect(result.output).toContain(check.prefix);
        expect(result.output, 'refused a population it should have covered').not.toMatch(
          /produced none for/,
        );
      }, 120_000);
    }

    it(`${check.script} exits 2 when one registered module is in neither root`, () => {
      // The discrimination the passing tree cannot make: this tree holds every
      // source the passing one holds, in the same two roots, minus one
      // `package.json`. A check that walked only `src/modules` would be red on
      // *both* trees; one that walked "whatever is under packages/" would be
      // green on both.
      const result = halfMoved.run(check.script, check.args);
      expect(result.status, result.output).toBe(2);
      expect(result.output).toContain(MADE_UP_STRANDED_MODULE);
    }, 120_000);
  }

  /**
   * Feature 111, Phase 2 — the fixture names a module the way the generator does
   * (FR-001, FR-005; `contracts/split-fixture-package-naming.md` § 1 and § 4).
   *
   * The specifier decides the **anchor**, not the address: `resolveManifestPath`
   * answers a bare specifier with the resolved `package.json` and a relative one
   * with the manifest module file, and every package-root asset is found by
   * joining a manifest declaration to `dirname(manifestPath)`. So a package is
   * named bare, a module in the application tree relatively, and a stranded
   * package — which has no `package.json` for a bare specifier to resolve —
   * relatively, as a half-finished `git mv` leaves it.
   */
  it('names every staged package bare and the other modules relatively (§ 1)', () => {
    const bare = (specifier: string): boolean => !specifier.startsWith('.');
    const splitSpecifiers = manifestIndexSpecifiers(split.root);
    const halfMovedSpecifiers = manifestIndexSpecifiers(halfMoved.root);
    for (const module of MADE_UP_MODULES) {
      if (module.root === 'package') {
        expect(splitSpecifiers).toContain(madeUpPackageName(module.id));
        continue;
      }
      const named = splitSpecifiers.filter((specifier) => specifier.includes(`/${module.id}/`));
      expect(named, `no specifier for ${module.id}`).toHaveLength(1);
      expect(named.filter(bare)).toEqual([]);
    }
    // The kept module is named exactly as the **real** index names it, read off
    // the committed artefact rather than composed here, so the next change of
    // spelling moves this assertion with it instead of stranding it.
    expect(splitSpecifiers).toContain(keptModuleSpecifier());
    expect(bare(keptModuleSpecifier()), keptModuleSpecifier()).toBe(true);
    // The stranded module is the refusal, not a preference: it has no
    // `package.json`, so `createRequire(...).resolve('<pkg>/package.json')`
    // throws inside `resolveManifestPath` at the index's first import, and every
    // spawned check would die at module resolution — a crash where the half-moved
    // proof above asserts an exit 2.
    const strandedSpecifiers = halfMovedSpecifiers.filter((specifier) =>
      specifier.includes(`/${MADE_UP_STRANDED_MODULE}/`),
    );
    expect(strandedSpecifiers, `no specifier for ${MADE_UP_STRANDED_MODULE}`).toHaveLength(1);
    expect(strandedSpecifiers.filter(bare)).toEqual([]);
    // And it is the *only* difference between the two trees' spellings, so the
    // stranding is what the half-moved proofs measure rather than a second
    // change riding along with it.
    expect(halfMovedSpecifiers.filter(bare).length).toBe(splitSpecifiers.filter(bare).length - 1);
  });

  it('reads every module\'s bundles, rather than one module\'s (§ 4.1)', () => {
    // A conditional predicate — the obligation attaches to a module's *first*
    // bundle — is vacuously clean over a tree whose modules ship nothing
    // findable, so this check's exit code is not evidence and its counts are.
    // Every module this tree registers ships both bundles at its own directory,
    // which is where a reader anchored at `dirname(manifestPath)` finds them:
    // the expectation is the index's own entry count, a second author for the
    // number the check prints.
    const counts = /modules shipping bundles=(\d+) shipping none=(\d+)/.exec(
      split.run('check-bundle-pairing.ts').output,
    );
    expect(counts, 'no bundle counts').not.toBeNull();
    const registered = manifestIndexSpecifiers(split.root).length;
    expect(Number(counts?.[1])).toBe(registered);
    expect(Number(counts?.[2])).toBe(0);
    // Not a vacuous agreement: a tree that registered one module would satisfy
    // both equalities above.
    expect(registered).toBeGreaterThan(MADE_UP_MODULES.length);
  });
});

describe('the made-up split tree is a split of its own', () => {
  it('places made-up modules in a package root and in the application tree', () => {
    // The two roots `module-roots.ts` derives a module directory from: a
    // workspace member declaring `endora: { type: 'module', id }`, and a
    // directory under the application's source root named after a registered id.
    for (const module of MADE_UP_MODULES) {
      if (module.root === 'package') {
        const declared = JSON.parse(
          readFileSync(join(split.root, 'packages', 'modules', module.id, 'package.json'), 'utf8'),
        ) as { endora?: { type?: string; id?: string } };
        expect(declared.endora).toEqual({ type: 'module', id: module.id });
      } else {
        expect(
          readFileSync(join(split.root, 'backend', 'src', 'modules', module.id, 'manifest.ts'), 'utf8'),
        ).toContain(`id: '${module.id}'`);
      }
    }
    expect(new Set(MADE_UP_MODULES.map((module) => module.root))).toEqual(
      new Set(['package', 'application']),
    );
  });

  it('strands a package that declares an error code', () => {
    // `check-error-translations` floors only the modules that **declare** an
    // error code — most modules ship no error sentence — so a stranded module
    // that declared none would leave that check green while every other went
    // red: a per-check answer, which is what a shared fixture must not have.
    const stranded = MADE_UP_MODULES.find((module) => module.id === MADE_UP_STRANDED_MODULE);
    expect(stranded?.root).toBe('package');
    expect(stranded?.files['src/manifest.ts']).toMatch(/errorCodes: \[\{ code: '[A-Z_]+'/);
  });

  it('lists only members of CHECKS as needing the whole tree', () => {
    const members = new Set(CHECKS.map((check) => check.script));
    expect(Object.keys(NEEDS_THE_WHOLE_TREE).filter((script) => !members.has(script))).toEqual([]);
  });
});
