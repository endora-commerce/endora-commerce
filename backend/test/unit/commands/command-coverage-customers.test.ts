import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — `customers` is drained:
 *
 * - the operator's password-reset request runs as `customer_accounts`'
 *   `customer_account.password_reset_requested` Command through
 *   `passwordResetService.issueResetTokenForAccount`, so the route writes no
 *   audit entry by hand;
 * - the address-book retirement job's `#audit` is a write started by a worker
 *   with no operator and no Command in scope, and carries its
 *   `command-coverage-ignore` where the row is written.
 *
 * So the module holds no ledger entry and the check reports nothing in it,
 * ledgered or not.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/customers/';

describe('check:command-coverage — customers drained (#2474)', () => {
  const sources = new Map(
    MODULE_LAYOUT.moduleWalkRoots.flatMap((root) =>
      collectScannedFiles(root)
        .map((file) => [MODULE_LAYOUT.keyOf(file), file] as const)
        .filter(([key]) => key.startsWith(PREFIX))
        .map(([key, file]) => [key, readFileSync(file, 'utf8')] as const),
    ),
  );

  it('reads the module', () => {
    const keys = [...sources.keys()];
    expect(keys.some((key) => key.endsWith('src/backend/routes.admin.ts'))).toBe(true);
    expect(keys.some((key) => key.endsWith('services/address-book-retirement-service.ts'))).toBe(true);
  });

  it('holds no ledger entry for the module', () => {
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => key.startsWith(PREFIX))).toEqual([]);
  });

  it('reports no hand-written audit site in the module, ledgered or not', () => {
    const verdict = judgeCommandCoverage(sources);
    expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    expect(verdict.ledgered.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
  });
});
