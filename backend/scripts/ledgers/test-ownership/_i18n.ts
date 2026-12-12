/**
 * Harness-free tests still under `backend/test` that name `_i18n` and no other
 * module (feature 106, `specs/106-module-owned-tests/`; contract §4).
 *
 * Keyed by the file's repository-relative path and never by a line — an entry keyed on a
 * line reds on any insertion above the site. Two-way: an unledgered file fails the build,
 * and an entry that no longer describes one fails it too, so the batch that moves a file
 * deletes its entry in the same merge request. Delete this file when the last entry goes;
 * an empty shard is refused, because a done signal that says nothing is not one.
 *
 * Most entries here are **scheduled**: the file is `_i18n`'s and the only thing
 * between it and its package is the batch that moves it. A retained entry — a plain
 * string — is the other claim, that the file is right to stay under `backend/test`;
 * the ones below read application sources a module package cannot import.
 */
import type { TestOwnershipLedgerEntry } from '../../check-test-ownership.js';

/**
 * The batch that retires every entry below.
 *
 * One constant rather than 12 copies of one sentence: the files differ, the
 * reason does not, and a per-file paraphrase would be 12 chances to write a
 * different one.
 */
const SCHEDULED: TestOwnershipLedgerEntry = {
  scheduled: true,
  reason:
    'Harness-free and single-owner, so contract §1 places it in ' +
    '`packages/modules/_i18n`. It has not moved: feature 106 moved the files whose ' +
    'subjects had already been packaged and left this one behind.',
  retiredBy:
    'The batch that moves `_i18n`\'s harness-free tests beside their subjects — ' +
    'feature 106\'s residue, tracked as `specs/109-backend-test-kit/` Phase 5.',
};

/**
 * Three entries stood here and are gone (`specs/117-instance-bring-up/` FR-030).
 *
 * They were not moved: their **subject** was. The error-code routing derivation
 * that `error-code-collision.test.ts` and `error-code-routing-equality.test.ts`
 * exercise, and that `check-inventory.test.ts` imported for one red proof, is
 * the platform's now — so none of the three names `_i18n` any more, and this
 * ledger's population is read out of a file's import specifiers rather than out
 * of the directory it sits in. The first two moved to `test/unit/kernel/`
 * beside their subject; the third stays where it is and is the repository's.
 */
export const entries: Readonly<Record<string, TestOwnershipLedgerEntry>> = {
  'backend/test/integration/_i18n/cli-reload.integration.test.ts':
    'Retained: it composes `_i18n` against the application database through ' +
    '`src/db/mikro-orm.config.ts` and `test/helpers/i18n-override-composition.ts`, neither of ' +
    'which a module package can import (`specs/206-module-translation-overrides/` FR-041, FR-071).',
  'backend/test/integration/_i18n/install-uninstall-bundles.integration.test.ts': SCHEDULED,
  'backend/test/integration/_i18n/key-renames-reconcile.integration.test.ts':
    'Retained: it composes `_i18n` against the application database through ' +
    '`src/db/mikro-orm.config.ts` and `test/helpers/i18n-override-composition.ts`, neither of ' +
    'which a module package can import (`specs/206-module-translation-overrides/` T091).',
  'backend/test/integration/_i18n/override-status-derivation.integration.test.ts':
    'Retained: it composes `_i18n` against the application database through ' +
    '`src/db/mikro-orm.config.ts` and `test/helpers/i18n-override-composition.ts`, neither of ' +
    'which a module package can import (`specs/206-module-translation-overrides/` T015).',
  'backend/test/integration/_i18n/translate-end-to-end.integration.test.ts': SCHEDULED,
  'backend/test/unit/_i18n/admin-routes-preference-port.test.ts': SCHEDULED,
  'backend/test/unit/_i18n/bundle-loader.unit.test.ts': SCHEDULED,
  'backend/test/unit/_i18n/i18n-service.unit.test.ts': SCHEDULED,
  'backend/test/unit/_i18n/missing-key-logger.unit.test.ts': SCHEDULED,
  'backend/test/unit/_i18n/package-bundle-reconcile.test.ts': SCHEDULED,
  'backend/test/unit/_i18n/reconcile-timing.test.ts': SCHEDULED,
  'backend/test/unit/_i18n/registered-bundles-shape.test.ts': SCHEDULED,
  'backend/test/overlay/overlay-translation-overrides.test.ts':
    "Retained: its subject is the selected deployment's overlay override files, read through " +
    '`src/overlay/overlay-roots.ts` and `src/lifecycle/registered-manifests.ts` — the ' +
    "application's, not this module's (`specs/206-module-translation-overrides/` T014).",
};
