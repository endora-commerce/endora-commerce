/**
 * Harness-free tests still under `backend/test` that name `newsletter` and no other
 * module (feature 106, `specs/106-module-owned-tests/`; contract §4).
 *
 * Keyed by the file's repository-relative path and never by a line — an entry keyed on a
 * line reds on any insertion above the site. Two-way: an unledgered file fails the build,
 * and an entry that no longer describes one fails it too, so the batch that moves a file
 * deletes its entry in the same merge request. Delete this file when the last entry goes;
 * an empty shard is refused, because a done signal that says nothing is not one.
 *
 * A **scheduled** entry says the file is `newsletter`'s and the only thing between it and
 * its package is the batch that moves it. A retained entry — a plain string — is the other
 * claim, that the file is right to stay under `backend/test`.
 */
import type { TestOwnershipLedgerEntry } from '../../check-test-ownership.js';

/**
 * The batch that retires the scheduled entry below.
 *
 * One constant, kept from when it served two entries: the reason is the
 * batch's, not the file's. The second entry went with its subject
 * (`specs/196-newsletter-consents/` T067: the consent CMS block is no longer seeded).
 */
const SCHEDULED: TestOwnershipLedgerEntry = {
  scheduled: true,
  reason:
    'Harness-free and single-owner, so contract §1 places it in ' +
    '`packages/modules/newsletter`. It has not moved: feature 106 moved the files whose ' +
    'subjects had already been packaged and left this one behind.',
  retiredBy:
    'The batch that moves `newsletter`\'s harness-free tests beside their subjects — ' +
    'feature 106\'s residue, tracked as `specs/109-backend-test-kit/` Phase 5.',
};

/**
 * Right to stay: what these hold is BullMQ's own behaviour on a live Redis — a schedule
 * installed once, a retried job, one job for a repeated id — which a fake would only
 * restate. A module package's suite has no Redis; the backend suite leases one.
 */
const NEEDS_LIVE_REDIS: TestOwnershipLedgerEntry =
  'Runs real BullMQ on a live Redis, which a module package\'s suite does not have; ' +
  'the backend suite leases one per invocation.';

/**
 * Nine entries stood here and are gone (**D-262** clause 1, 2026-09-21).
 *
 * They were not moved: the placement predicate took a third member. Each of them calls
 * `setupTestDb`, which awaits the generated entity index and the migration registry,
 * so contract §1 reads each as the **host's** file wherever it sits. The entries promised a
 * batch that would move them into the package, and that is a move D-252 forbids — an entry
 * scheduling an impossible move is worse than no entry.
 */
export const entries: Readonly<Record<string, TestOwnershipLedgerEntry>> = {
  'backend/test/integration/newsletter/automation-repair-queue.test.ts': NEEDS_LIVE_REDIS,
  'backend/test/integration/newsletter/campaign-plan-queue.test.ts': NEEDS_LIVE_REDIS,
  'backend/test/integration/newsletter/confirmation-queue.test.ts': NEEDS_LIVE_REDIS,
  'backend/test/integration/newsletter/erasure-notice-queue.test.ts': NEEDS_LIVE_REDIS,
  'backend/test/integration/newsletter/send-worker-runtime.test.ts': SCHEDULED,
};
