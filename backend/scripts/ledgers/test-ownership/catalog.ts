/**
 * Harness-free tests still under `backend/test` that name `catalog` and no other
 * module (feature 106, `specs/106-module-owned-tests/`; contract §4).
 *
 * Keyed by the file's repository-relative path and never by a line — an entry keyed on a
 * line reds on any insertion above the site. Two-way: an unledgered file fails the build,
 * and an entry that no longer describes one fails it too, so the batch that moves a file
 * deletes its entry in the same merge request. Delete this file when the last entry goes;
 * an empty shard is refused, because a done signal that says nothing is not one.
 *
 * Every entry here but one is **scheduled**: the file is `catalog`'s and the only thing
 * between it and its package is the batch that moves it. A retained entry — a plain string —
 * is the other claim, that the file is right to stay under `backend/test`; the one below says
 * why.
 */
import type { TestOwnershipLedgerEntry } from '../../check-test-ownership.js';

/**
 * The batch that retires every entry below.
 *
 * One constant rather than 3 copies of one sentence: the files differ, the
 * reason does not, and a per-file paraphrase would be 3 chances to write a
 * different one.
 */
const SCHEDULED: TestOwnershipLedgerEntry = {
  scheduled: true,
  reason:
    'Harness-free and single-owner, so contract §1 places it in ' +
    '`packages/modules/catalog`. It has not moved: feature 106 moved the files whose ' +
    'subjects had already been packaged and left this one behind.',
  retiredBy:
    'The batch that moves `catalog`\'s harness-free tests beside their subjects — ' +
    'feature 106\'s residue, tracked as `specs/109-backend-test-kit/` Phase 5.',
};

/**
 * Route tests written after feature 106, which cannot be placed in the package yet
 * for a reason of its own rather than having been left behind.
 */
const NEEDS_CHANNEL_SCOPE: TestOwnershipLedgerEntry = {
  scheduled: true,
  reason:
    'Single-owner route test (issues #249, #1326): it mounts `catalog`\'s public routes on requests ' +
    'carrying a resolved sales channel, and the published kernel barrel opens no channel ' +
    'scope — `enterSystemScope` omits `channel` — so it uses the host\'s `enterPlatformScope`, ' +
    'as its neighbour `public-search-backend-presence.test.ts` does.',
  retiredBy: SCHEDULED.retiredBy,
};

/**
 * Three entries stood here and are gone (**D-262** clause 1, 2026-09-21).
 *
 * They were not moved: the placement predicate took a third member. Each of them calls
 * `setupTestDb`, which awaits the generated entity index and the migration registry,
 * so contract §1 reads each as the **host's** file wherever it sits. The entries promised a
 * batch that would move them into the package, and that is a move D-252 forbids — an entry
 * scheduling an impossible move is worse than no entry.
 */
export const entries: Readonly<Record<string, TestOwnershipLedgerEntry>> = {
  'backend/test/unit/catalog/bulk-notification-presence.test.ts': SCHEDULED,
  'backend/test/unit/catalog/category-url-keys-release-gate.test.ts':
    'Retained: it reads the registered manifests (`src/lifecycle/registered-manifests.ts`), the ' +
    'generated list helpers under `test/helpers/` and `test/unit/catalog/category-url-key-writer-ownership.test.ts`, ' +
    'none of which a module package can import, and spec 214 names this path for its release gate ' +
    '(`specs/214-category-url-keys/` T061).',
  'backend/test/unit/catalog/public-filters-query.test.ts': NEEDS_CHANNEL_SCOPE,
  'backend/test/unit/catalog/public-listing-currency.test.ts': NEEDS_CHANNEL_SCOPE,
  'backend/test/unit/catalog/public-search-backend-presence.test.ts': SCHEDULED,
  'backend/test/unit/catalog/published-port-names.test.ts': SCHEDULED,
};
