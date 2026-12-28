/**
 * Harness-free tests still under `backend/test` that name `customers` and no other
 * module (feature 106, `specs/106-module-owned-tests/`; contract §4).
 *
 * Keyed by the file's repository-relative path and never by a line — an entry keyed on a
 * line reds on any insertion above the site. Two-way: an unledgered file fails the build,
 * and an entry that no longer describes one fails it too, so the batch that moves a file
 * deletes its entry in the same merge request. Delete this file when the last entry goes;
 * an empty shard is refused, because a done signal that says nothing is not one.
 *
 * A **scheduled** entry is a file that is `customers`'s, and the only thing between it
 * and its package is the batch that moves it. A retained entry — a plain string — is the
 * other claim, that the file is right to stay under `backend/test`.
 */
import type { TestOwnershipLedgerEntry } from '../../check-test-ownership.js';

/**
 * The batch that retires every entry below.
 *
 * One constant rather than 1 copies of one sentence: the files differ, the
 * reason does not, and a per-file paraphrase would be 1 chances to write a
 * different one.
 */
const SCHEDULED: TestOwnershipLedgerEntry = {
  scheduled: true,
  reason:
    'Harness-free and single-owner, so contract §1 places it in ' +
    '`packages/modules/customers`. It has not moved: feature 106 moved the files whose ' +
    'subjects had already been packaged and left this one behind.',
  retiredBy:
    'The batch that moves `customers`\'s harness-free tests beside their subjects — ' +
    'feature 106\'s residue, tracked as `specs/109-backend-test-kit/` Phase 5.',
};

/**
 * Right to stay: what it holds is BullMQ's own behaviour on a live Redis — a waiting job,
 * a delayed retry and a job scheduler a release-1 process left, all gone after
 * `obliterate` — which a fake would only restate (`specs/173-b2c-address-book-merge/`
 * release 2). The package's own `retired-address-book-queue.test.ts` holds the same
 * helper over a fake. A module package's suite has no Redis; the backend suite has one.
 */
const NEEDS_LIVE_REDIS: TestOwnershipLedgerEntry =
  'Runs real BullMQ on a live Redis, which a module package\'s suite does not have; ' +
  'the backend suite has one.';

export const entries: Readonly<Record<string, TestOwnershipLedgerEntry>> = {
  'backend/test/integration/customers/retired-address-book-queue.test.ts': NEEDS_LIVE_REDIS,
  'backend/test/unit/customers/customer-detail-channels-port.test.ts': SCHEDULED,
};
