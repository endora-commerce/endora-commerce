import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createMovedModuleTreeFixture,
  disposeFixtures,
  FIXTURE_DISPOSAL_BUDGET,
  endoraSpecifierResolutions,
  KEPT_MODULE,
  prefetchChecks,
  type CheckRequest,
  type MovedModuleTreeFixture,
} from '../../helpers/moved-module-tree-fixture.js';
import {
  CHECK_REQUESTS,
  CHECKS,
  expectNoFirstPartySpecifierEscapes,
  extra,
  prefetchBudget,
  SPAWN_CONCURRENCY,
} from '../../helpers/moved-module-tree-checks.js';
import {
  modulesWithoutSources,
  moduleIdOf,
  vacuousModulePopulation,
} from '../../../scripts/lib/module-population.js';

/**
 * Issue #215 — the checks are the instruments that would tell you a module-tree
 * move went wrong, and they reported a clean tree while it was moving.
 *
 * 1364 of the 1469 `.ts` files under `backend/src` are in `src/modules`. Each
 * check below walks that tree, and each guarded the walk with a test for
 * emptiness — `files.length === 0`, a surviving `lazyPort`, a readable manifest
 * index. Every one of those catches the **total** loss and none catches what
 * actually happens: the walk comes back with the other 105 files, analyses
 * them, finds nothing wrong in them, and prints `violations=0`.
 *
 * Measured on this tree, with `src/modules` moved out of `src`: eight checks
 * exited 0 and reported clean. Three others were red only by accident — a
 * ledger of 157 entries going stale, an allow-list going stale — which is a
 * red that disappears the day the ledger drains. And four more survive a
 * *partial* move, the one a package split actually performs, because their
 * floor is "at least one" rather than "all of them".
 *
 * Two of the eight did not even lose their numbers:
 * `check-entity-tenant-classification` reported `entities=221 classified=221`
 * with the module tree renamed out from under it, because its walk is
 * path-agnostic and only the *attribution* broke.
 *
 * So the assertions are behavioural — each check is spawned over a fixture
 * backend the way CI spawns it — and each comes with its control:
 *
 *   * the check **exits 2** over a residue, not 0 and not 1;
 *   * its message reports a **non-empty** walk, which is the whole point: the
 *     old predicate was satisfied by this exact fixture;
 *   * and over the same fixture with a registry that **agrees** with it, no
 *     check refuses the population — so the refusal above is the missing
 *     modules rather than anything else the fixture did.
 *
 * The list is `test/helpers/moved-module-tree-checks.ts`', and this file holds
 * only the moved tree's half of it. Following a tree split across two roots is
 * `moved-module-tree-split.test.ts` and `moved-module-tree-whole.test.ts` — one
 * file per fixture tree, so the suite's workers spawn the three side by side.
 */

const MOVED_REQUESTS: readonly CheckRequest[] = [...CHECK_REQUESTS, extra('check-admin-zones.ts')];

let moved: MovedModuleTreeFixture;
let agreeing: MovedModuleTreeFixture;

beforeAll(async () => {
  moved = createMovedModuleTreeFixture();
  agreeing = createMovedModuleTreeFixture({ registeredIds: [KEPT_MODULE] });
  await prefetchChecks(
    [
      { fixture: moved, requests: MOVED_REQUESTS },
      { fixture: agreeing, requests: CHECK_REQUESTS },
    ],
    SPAWN_CONCURRENCY,
  );
}, prefetchBudget(MOVED_REQUESTS.length + CHECK_REQUESTS.length));

afterAll(() => disposeFixtures(moved, agreeing), FIXTURE_DISPOSAL_BUDGET);

describe('a moved module tree is refused, not reported clean (issue #215)', () => {
  for (const check of CHECKS) {
    it(`${check.script} exits 2 over a residue the old guard called clean`, () => {
      const result = moved.run(check.script, check.args);
      expect(result.status, result.output).toBe(2);
      expect(result.output).toContain(check.prefix);
      // The discrimination that matters, asserted in the same run so it costs
      // no second spawn: `files.length === 0` was **green** on this fixture, so
      // a proof that only read the exit code could not tell the new guard from
      // the old one.
      const read = /the walk read (\d+) file\(s\)/.exec(result.output);
      expect(read, `no walk size in: ${result.output}`).not.toBeNull();
      expect(Number(read?.[1])).toBeGreaterThan(0);
    });

    it(`${check.script} does not refuse the same tree when the registry agrees`, () => {
      // The control is the *reason*, not the exit code. Four of the thirteen
      // carry floors of their own that a 16-file tree trips as well
      // (`check-port-shape` still exits 2 here, on "no published port"), and an
      // assertion on the code alone would either fail on those or, worse, pass
      // on a fixture that was broken in some way unrelated to the population.
      const result = agreeing.run(check.script, check.args);
      expect(result.output, `refused the population it was given: ${result.output}`).not.toMatch(
        /produced none for/,
      );
      // An explicit budget, the one this file's split-tree cases already carry,
      // because the suite's 30 s default was the thing being measured rather
      // than the check. `check-test-ownership.ts` is the slow member — it runs
      // to completion over the staged tree instead of refusing early — and on
      // a hosted runner its control took 16.0 s, 26.9 s, 27.9 s and 29.6 s on
      // four green runs of 2026-10-09 and 30.4 s and 30.9 s on two red ones,
      // over trees that differ by nothing this case reads.
    }, 120_000);
  }
});

describe('a fixture resolves its own packages, not the real checkout\'s (feature 111, FR-003)', () => {
  it('resolves every first-party specifier the moved tree names inside itself', () => {
    expectNoFirstPartySpecifierEscapes('moved', endoraSpecifierResolutions(moved.root));
    expectNoFirstPartySpecifierEscapes('agreeing', endoraSpecifierResolutions(agreeing.root));
  });

  it('goes red over a fixture that borrows this repository\'s node_modules', () => {
    // The red proof, and it has to be a **built** fixture: the escape is silent
    // by construction — the borrowed tree resolves to a complete package and
    // every reader is happy — so there is nothing to go red over until a
    // fixture is standing that does it. The input enters at the top of the
    // analysis (issue #130) rather than as a value the guard normally computes.
    const borrowed = createMovedModuleTreeFixture({ borrowNodeModules: true });
    try {
      const resolutions = endoraSpecifierResolutions(borrowed.root);
      const escaped = resolutions.filter((resolution) => resolution.verdict === 'escaped');
      expect(escaped.length, JSON.stringify(resolutions, null, 2)).toBeGreaterThan(0);
      // It names the escaping specifier and its target, because a guard that
      // only said "something escaped" would send its reader to the wrong file.
      for (const resolution of escaped) {
        expect(resolution.specifier).toMatch(/^@endora-commerce\//);
        expect(resolution.target).not.toBeNull();
        expect(resolution.target).not.toContain(borrowed.root);
      }
      expect(escaped.map((resolution) => resolution.specifier)).toContain(
        '@endora-commerce/contracts',
      );
      expect(() => expectNoFirstPartySpecifierEscapes('borrowed', resolutions)).toThrow(
        /left the fixture and answered another checkout/,
      );
    } finally {
      borrowed.cleanup();
    }
  });
});

/**
 * Feature 111, Phase 4 — `check-admin-zones` over the moved tree, in a block of
 * its own (FR-008). Over a tree with no admin render at all this check's *own*
 * vacuous refusal fires before the module floor, so its moved-tree message is
 * the zone one and carries no walk size, which is what every member of `CHECKS`
 * is held to. Its floor is exercised over the whole tree's half-moved copy, in
 * `moved-module-tree-whole.test.ts`.
 */
describe('check-admin-zones over a moved tree', () => {
  it('check-admin-zones refuses a moved tree, for its own reason rather than the floor\'s', () => {
    const result = moved.run('check-admin-zones.ts');
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain('[admin-zones]');
    // Named rather than merely counted, because this is the discrimination the
    // block above is worth nothing without — and because which refusal fires is
    // the fact that keeps it out of `CHECKS`.
    expect(result.output).toContain('neither a render nor a contribution');
  }, 120_000);
});

describe('the population floor itself', () => {
  it('reads the module id out of a core path and an overlay path alike', () => {
    expect(moduleIdOf('modules/blog/backend.ts')).toBe('blog');
    expect(moduleIdOf('apps/example/modules/example_overlay/backend.ts')).toBe('example_overlay');
    expect(moduleIdOf('/abs/backend/src/modules/orders/services/order.service.ts')).toBe('orders');
    expect(moduleIdOf('kernel/lifecycle/plugin-helpers.ts')).toBeNull();
    // `node_modules/` is not a module tree, and a segment match that forgot the
    // separator would call every dependency one.
    expect(moduleIdOf('node_modules/typescript/lib/tsc.js')).toBeNull();
  });

  it('names the modules the walk missed rather than counting them', () => {
    const missing = modulesWithoutSources({
      registered: ['blog', 'cms', 'orders'],
      files: ['kernel/x.ts', 'apps/example/modules/example_overlay/backend.ts', 'modules/blog/a.ts'],
    });
    expect(missing).toEqual(['cms', 'orders']);
  });

  it('honours the exclusions a check declares, so its floor is the tree it reads', () => {
    // `check-command-coverage` excludes the audit writer by argument, and a
    // floor that asked for it would fail on every clean run.
    expect(
      modulesWithoutSources({
        registered: ['audit_logs', 'orders'],
        files: ['modules/orders/a.ts'],
        excluded: ['audit_logs'],
      }),
    ).toEqual([]);
  });

  it('refuses an index that registers nothing, rather than reading it as "all present"', () => {
    expect(vacuousModulePopulation({ registered: [], files: ['modules/blog/a.ts'] })).toMatch(
      /registers no module/,
    );
  });

  it('is silent when every registered module turned up', () => {
    expect(
      vacuousModulePopulation({
        registered: ['blog', 'orders'],
        files: ['modules/blog/a.ts', 'modules/orders/b.ts'],
      }),
    ).toBeNull();
  });
});
