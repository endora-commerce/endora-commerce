/**
 * Harness-free tests still under `backend/test` that name `product_feeds` and no other
 * module (feature 106, `specs/106-module-owned-tests/`; contract §4).
 *
 * Keyed by the file's repository-relative path and never by a line — an entry keyed on a
 * line reds on any insertion above the site. Two-way: an unledgered file fails the build,
 * and an entry that no longer describes one fails it too, so the batch that moves a file
 * deletes its entry in the same merge request. Delete this file when the last entry goes;
 * an empty shard is refused, because a done signal that says nothing is not one.
 *
 * A **scheduled** entry is `product_feeds`'s file, and the only thing between it and its
 * package is the batch that moves it. The one plain string is the other claim, that the
 * file is right to stay under `backend/test`.
 */
import type { TestOwnershipLedgerEntry } from '../../check-test-ownership.js';

/**
 * The batch that retires every entry below.
 *
 * One constant rather than 6 copies of one sentence: the files differ, the
 * reason does not, and a per-file paraphrase would be 6 chances to write a
 * different one.
 */
const SCHEDULED: TestOwnershipLedgerEntry = {
  scheduled: true,
  reason:
    'Harness-free and single-owner, so contract §1 places it in ' +
    '`packages/modules/product_feeds`. It has not moved: feature 106 moved the files whose ' +
    'subjects had already been packaged and left this one behind.',
  retiredBy:
    'The batch that moves `product_feeds`\'s harness-free tests beside their subjects — ' +
    'feature 106\'s residue, tracked as `specs/109-backend-test-kit/` Phase 5.',
};

export const entries: Readonly<Record<string, TestOwnershipLedgerEntry>> = {
  'backend/test/integration/product_feeds/stopped-schedule.test.ts':
    'The loop it holds (issue #3486) is BullMQ\'s own, so it runs against a live Redis. A ' +
    'package\'s suite has no services; the backend integration suite has them.',
  'backend/test/unit/product_feeds/boot-hook-presence.test.ts': SCHEDULED,
  'backend/test/unit/product_feeds/boot-reconcile-presence.test.ts': SCHEDULED,
  'backend/test/unit/product_feeds/feed-token.test.ts': SCHEDULED,
  'backend/test/unit/product_feeds/gallery-comes-from-catalog.test.ts': SCHEDULED,
  'backend/test/unit/product_feeds/named-list-price-port.test.ts': SCHEDULED,
  'backend/test/unit/product_feeds/notification-presence.test.ts': SCHEDULED,
};
