import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — `customer_accounts`' password change and its attach to an
 * Organization are drained:
 *
 * - `customerAuthService.changePassword` runs the
 *   `customer_account.change_password` Command, so the service writes no audit
 *   entry by hand;
 * - `customerAccountMemberWritePort.attachToOrganization` runs the
 *   `customer_account.attach_organization` Command.
 *
 * Neither unit is ledgered or reported any more. The module's other sites in
 * `password-reset-service.ts` are not this change's, so this test names the
 * two drained units rather than the module's whole remainder.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/customer_accounts/';
const DRAINED = [
  'packages/modules/customer_accounts/src/backend/services/customer-account-ports.ts:attachToOrganization',
  'packages/modules/customer_accounts/src/backend/services/customer-auth-service.ts:changePassword',
];

describe('check:command-coverage — customer_accounts password change and attach drained (#2474)', () => {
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
  });

  it('holds no ledger entry for the two drained units', () => {
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => DRAINED.includes(key))).toEqual([]);
  });

  it('reports neither unit, ledgered or not, and nothing blocking in the module', () => {
    const verdict = judgeCommandCoverage(sources);
    expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    const ledgered = verdict.ledgered.map((f) => `${f.filePath}:${f.method}`);
    expect(ledgered.filter((site) => DRAINED.includes(site))).toEqual([]);
  });
});
