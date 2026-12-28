import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createSplitModuleTreeFixture,
  disposeFixtures,
  endoraSpecifierResolutions,
  FIXTURE_DISPOSAL_BUDGET,
  MADE_UP_STRANDED_MODULE,
  prefetchChecks,
  type CheckRequest,
  type MovedModuleTreeFixture,
} from '../../helpers/moved-module-tree-fixture.js';
import {
  CHECKS,
  expectNoFirstPartySpecifierEscapes,
  extra,
  NEEDS_THE_WHOLE_TREE,
  prefetchBudget,
  SPAWN_CONCURRENCY,
} from '../../helpers/moved-module-tree-checks.js';

/**
 * Feature 080, T040a, for the checks whose **passing** verdict needs this
 * repository's whole tree — the ones `NEEDS_THE_WHOLE_TREE` lists, with the
 * reason beside each, and the two admin checks.
 *
 * The tree is a copy of this checkout with the made-up modules of
 * `moved-module-tree-split.test.ts` added in both roots: two as workspace
 * packages beside the real ones, one in `backend/src/modules`. So it is a split
 * of its own — the real tree alone holds every module in a package — and every
 * check here reads both roots or refuses the module it missed. Their half-moved
 * proofs are in that file, over the made-up tree: the module floor fires before
 * a ledger or a non-module population is read.
 *
 * Two of the made-up modules — one per root — declare an error code, and here
 * the fixture adds both to its own copy of the contracts' `ERROR_CODES`: the
 * whole tree's `check-error-translations` reconciles the enumeration with the
 * declarations in both directions, and floors only modules that declare a
 * code, so a module that declared none would leave its root unread by that
 * check.
 *
 * **`check-test-ownership` passes over the whole tree without the made-up
 * modules.** It reads every module directory as a package: a module in the
 * application tree is short of a package test script (its owning member is the
 * backend), and a test placed beside it names the application, so no module in
 * that root can satisfy it. Measured on 2026-12-27 over this tree: exit 2,
 * `package-test-scripts` 76 of 77. Its second root here is the platform-resident
 * `_lifecycle`.
 */

const TEST_OWNERSHIP = 'check-test-ownership.ts';

const WHOLE_TREE_CHECKS = CHECKS.filter((check) => NEEDS_THE_WHOLE_TREE[check.script] !== undefined);

const WHOLE_REQUESTS: readonly CheckRequest[] = [
  ...WHOLE_TREE_CHECKS.filter((check) => check.script !== TEST_OWNERSHIP).map((check) => ({
    script: check.script,
    args: check.args,
  })),
  extra('check-admin-zones.ts'),
  extra('check-admin-surface.ts'),
];
const HALF_MOVED_REQUESTS: readonly CheckRequest[] = [extra('check-admin-zones.ts')];
const WITHOUT_MADE_UP_REQUESTS: readonly CheckRequest[] = [extra(TEST_OWNERSHIP)];

let whole: MovedModuleTreeFixture;
let halfMoved: MovedModuleTreeFixture;
let withoutMadeUp: MovedModuleTreeFixture;

beforeAll(async () => {
  whole = createSplitModuleTreeFixture({ madeUp: { enumerateErrorCodes: true } });
  halfMoved = createSplitModuleTreeFixture({ madeUp: { stranded: true, enumerateErrorCodes: true } });
  withoutMadeUp = createSplitModuleTreeFixture();
  await prefetchChecks(
    [
      { fixture: whole, requests: WHOLE_REQUESTS },
      { fixture: halfMoved, requests: HALF_MOVED_REQUESTS },
      { fixture: withoutMadeUp, requests: WITHOUT_MADE_UP_REQUESTS },
    ],
    SPAWN_CONCURRENCY,
  );
}, prefetchBudget(WHOLE_REQUESTS.length + HALF_MOVED_REQUESTS.length + WITHOUT_MADE_UP_REQUESTS.length));

afterAll(() => disposeFixtures(whole, halfMoved, withoutMadeUp), FIXTURE_DISPOSAL_BUDGET);

describe('a split module tree is read in full, not in half, over the whole tree (feature 080, T040a)', () => {
  it('resolves every first-party specifier the whole trees name inside themselves', () => {
    // The tree this matters most for. It holds every member of this checkout's
    // `@endora-commerce` scope, so with a borrowed tree every one of them would
    // answer the real checkout — including the module packages whose *location*
    // is the whole subject of the proofs here.
    expectNoFirstPartySpecifierEscapes('whole', endoraSpecifierResolutions(whole.root));
    expectNoFirstPartySpecifierEscapes('half-moved', endoraSpecifierResolutions(halfMoved.root));
    expectNoFirstPartySpecifierEscapes(
      'without made-up modules',
      endoraSpecifierResolutions(withoutMadeUp.root),
    );
  }, 120_000);

  for (const check of WHOLE_TREE_CHECKS) {
    it(`${check.script} reads both roots and passes`, () => {
      const tree = check.script === TEST_OWNERSHIP ? withoutMadeUp : whole;
      const result = tree.run(check.script, check.args);
      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain(check.prefix);
      expect(result.output, 'refused a population it should have covered').not.toMatch(
        /produced none for/,
      );
    }, 120_000);
  }

  for (const script of ['check-action-route-permissions.ts', 'check-module-docs.ts']) {
    it(`${script} has an emitted artefact to judge for staleness (§ 4.2)`, () => {
      // `emitted-freshness.ts`' subject is *the file whose bytes the run read*,
      // and a registry naming a package's **source** has no staleness question —
      // correctly, and with the consequence that these two checks exercised
      // `stale-artefact` / `unpairable-artefact` only in their own companion
      // tests. The token is the observable that the anchor moved; an exit-code
      // assertion would not notice it going away.
      const token = /emitted-manifests:(\d+)\/(\d+)/.exec(whole.run(script).output);
      expect(token, `${script} printed no emitted-manifests token`).not.toBeNull();
      expect(Number(token?.[2])).toBeGreaterThan(0);
      expect(token?.[1]).toBe(token?.[2]);
    }, 120_000);
  }

  /**
   * Feature 111, Phase 3 — the trees the fixture was missing (FR-006, FR-007).
   *
   * A refusal is printed *before* a `read:` line, so a token that only exists on
   * the far side of the vacuous gate is what says the population arrived; an
   * exit code would also be satisfied by a check that started failing for some
   * reason of its own.
   */
  it('check-test-ownership reads both addends of its union over the split tree (§ 3.1)', () => {
    const result = withoutMadeUp.run(TEST_OWNERSHIP);
    expect(result.status, result.output).toBe(0);
    // Each addend is floored separately in the check, because a union whose
    // addends are not is a half that can go to zero unnoticed — and an exit code
    // cannot carry that.
    const counts = /application=(\d+) packages=(\d+)/.exec(result.output);
    expect(counts, `no test-ownership counts in: ${result.output}`).not.toBeNull();
    expect(Number(counts?.[1])).toBeGreaterThan(0);
    expect(Number(counts?.[2])).toBeGreaterThan(0);
  }, 120_000);

  it('check-admin-surface no longer refuses for a population the fixture did not stage (§ 3.2)', () => {
    // Its published set: the kit's own `exports` map, read once the kit is a
    // member of this workspace. Not an assertion that the check *passes* — what
    // this feature owes it is a population, and its findings and ledgers are its
    // own. Exit 2 is the one answer that says the fixture is still short.
    //
    // It stays out of `CHECKS` on a measurement rather than on a shortfall: over
    // a half-moved tree it exits **0**, its `manifest-index` expectation
    // shrinking with the module the fixture strands, so the shared list would
    // assert no discrimination for it.
    const result = whole.run('check-admin-surface.ts');
    expect(result.status, result.output).not.toBe(2);
    expect(result.output).not.toContain('refusing to report a vacuous pass');
    const read = /admin-kit-exports:(\d+)\/(\d+)/.exec(result.output);
    expect(read, `check-admin-surface printed no admin-kit-exports token: ${result.output}`).not.toBeNull();
    expect(Number(read?.[2])).toBeGreaterThan(0);
    expect(read?.[1]).toBe(read?.[2]);
  }, 120_000);

  /**
   * Feature 111, Phase 4 — `check-admin-zones` discriminates, in a block of its
   * own (FR-008). Over a tree with no admin render at all — the moved tree, and
   * the made-up split tree — its own zone refusal fires before the module floor,
   * so the floor is exercised where it can be: over the whole tree's half-moved
   * copy. Its moved-tree refusal is in `moved-module-tree.test.ts`.
   */
  it('check-admin-zones reads both roots and passes over the split tree', () => {
    const result = whole.run('check-admin-zones.ts');
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('[admin-zones]');
    expect(result.output, 'refused a population it should have covered').not.toMatch(
      /produced none for/,
    );
    // The `admin-ui` token counts the family members **other than** the kit, so
    // it is only printed once the kit itself is one. It is the observable that
    // FR-007's staging arrived, and an exit code would not carry it.
    const admin = /admin-ui:(\d+)\/(\d+)/.exec(result.output);
    expect(admin, `no admin-ui token in: ${result.output}`).not.toBeNull();
    expect(Number(admin?.[2])).toBeGreaterThan(0);
    expect(admin?.[1]).toBe(admin?.[2]);
    // And the module half, which is the one this block is about: both floors
    // covered, neither short.
    const modules = /module-admin:(\d+)\/(\d+)/.exec(result.output);
    expect(modules, `no module-admin token in: ${result.output}`).not.toBeNull();
    expect(modules?.[1]).toBe(modules?.[2]);
  }, 120_000);

  it('check-admin-zones exits 2 on its module floor when one module is in neither root', () => {
    // The floor itself, and the tree that can reach it: the half-moved tree
    // holds every admin render the passing one holds, so the zone refusal is
    // satisfied and the module population is what is short.
    const result = halfMoved.run('check-admin-zones.ts');
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain(MADE_UP_STRANDED_MODULE);
    expect(result.output).toMatch(/the walk read \d+ file\(s\)/);
  }, 120_000);

  it('check-singleton-identity finds its allowances used, not stale (§ 4.3)', () => {
    // `WHOLE_FILE_REACHES_ALLOWED`'s entries say the artefact sharing the
    // process is the package's **root** export — the manifest the index
    // imports. Staleness is judged only in the tree that holds the file, and all
    // the allowances name a file under `backend/test`, so a `sites` count of
    // zero beside a healthy file count would be issue #237's shape: a syntax
    // walk that classified nothing.
    const result = whole.run('check-singleton-identity.ts');
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('violations=0');
    expect(result.output).not.toContain('stale-allowance');
    const sites = / sites=(\d+)/.exec(result.output);
    expect(sites, `no read-size line in: ${result.output}`).not.toBeNull();
    expect(Number(sites?.[1])).toBeGreaterThan(0);
  }, 120_000);
});
