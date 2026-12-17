import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — `customer_accounts`' hand-written audit entries are drained:
 *
 * - `customerAuthService.changePassword` runs the
 *   `customer_account.change_password` Command, so the service writes no audit
 *   entry by hand;
 * - `customerAccountMemberWritePort.attachToOrganization` runs the
 *   `customer_account.attach_organization` Command;
 * - `passwordResetService.confirmReset` runs the
 *   `customer_account.password_reset` Command.
 *
 * None of the three is ledgered or reported any more, and the module has no
 * ledger entry left: its throttled reset request is a marked event row
 * (`command-coverage-event-rows.test.ts`).
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/customer_accounts/';
const DRAINED = [
  'packages/modules/customer_accounts/src/backend/services/customer-account-ports.ts:attachToOrganization',
  'packages/modules/customer_accounts/src/backend/services/customer-auth-service.ts:changePassword',
  'packages/modules/customer_accounts/src/backend/services/password-reset-service.ts:confirmReset',
];

describe('check:command-coverage — customer_accounts drained (#2474)', () => {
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
    expect(keys.some((key) => key.endsWith('services/customer-auth-service.ts'))).toBe(true);
    expect(keys.some((key) => key.endsWith('services/customer-account-ports.ts'))).toBe(true);
    expect(keys.some((key) => key.endsWith('services/password-reset-service.ts'))).toBe(true);
  });

  it('holds no ledger entry for the drained units, nor any other in the module', () => {
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => DRAINED.includes(key))).toEqual([]);
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => key.startsWith(PREFIX))).toEqual([]);
  });

  it('reports none of the drained units, and nothing in the module, ledgered or not', () => {
    const verdict = judgeCommandCoverage(sources);
    expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    expect(verdict.ledgered.map((f) => `${f.filePath}:${f.method}`)).toEqual([]);
  });
});
