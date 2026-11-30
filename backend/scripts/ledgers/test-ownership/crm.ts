/**
 * Harness-free tests still under `backend/test` that name `crm` and no other
 * module (feature 106, `specs/106-module-owned-tests/`; contract §4).
 *
 * Keyed by the file's repository-relative path and never by a line — an entry keyed on a
 * line reds on any insertion above the site. Two-way: an unledgered file fails the build,
 * and an entry that no longer describes one fails it too, so the batch that moves a file
 * deletes its entry in the same merge request. Delete this file when the last entry goes;
 * an empty shard is refused, because a done signal that says nothing is not one.
 *
 * The one entry is **retained**, not scheduled — a plain string, the claim that the file is
 * right to stay under `backend/test`: `specs/193-admin-form-extensions/` WP-E4's.
 */
import type { TestOwnershipLedgerEntry } from '../../check-test-ownership.js';

export const entries: Readonly<Record<string, TestOwnershipLedgerEntry>> = {
  // Retained: its subject is the composition — `crm`'s writer registration sealed into the
  // platform's form registry beside a deployment override, consulted by the command-hook
  // registry on the real bus.
  'backend/test/unit/crm/opportunity-field-rules.test.ts':
    'Composes the host: it seals `FormRegistry` and `CommandHookRegistry` from ' +
    '`@endora-commerce/platform/composition`, a host-internal subpath contract §3 refuses a package ' +
    'test, and binds `crm`\'s own Commands with a deployment override (`specs/193-admin-form-extensions/` ' +
    'WP-E4, FR-041). The package can name neither.',
};
