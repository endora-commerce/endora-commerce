import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — `mfa`'s enrolment writes are drained:
 *
 * - `MfaEnrolmentService.setup`, `activate`, `disable`,
 *   `regenerateRecoveryCodes` and `reset` run the `mfa.setup`, `mfa.enabled`,
 *   `mfa.disabled`, `mfa.recovery_codes_regenerated` and `mfa.reset` Commands,
 *   so the service's private `#audit` helper is gone;
 * - the account-settings routes and the administrator's single and bulk reset
 *   record nothing by hand: the bulk reset is one `mfa.reset_bulk` Command
 *   running an `mfa.reset` child per account.
 *
 * - a federated sign-in writes its link as a Command: `mfa.social_linked` for
 *   an administrator, `mfa.social_account_created` for a new customer account;
 * - the second step's `mfa.second_step_locked` and `mfa.recovery_code_used`
 *   rows, and the row recording the administrator sessions a new requirement
 *   ends, are event rows with no data change of their own, recorded where they
 *   are decided, and carry a `command-coverage-ignore` marker.
 *
 * None of the module's fourteen units is ledgered or reported any more.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/mfa/';
const BACKEND = 'packages/modules/mfa/src/backend';
const DRAINED = [
  `${BACKEND}/routes.admin.ts:POST /api/v1/admin/customers/:customerId/mfa/reset`,
  `${BACKEND}/routes.admin.ts:POST /api/v1/admin/mfa/reset-bulk`,
  `${BACKEND}/routes.self-service.ts:registerMfaSelfServiceRoutes`,
  `${BACKEND}/services/mfa-enrolment-service.ts:#audit`,
  `${BACKEND}/services/mfa-enrolment-service.ts:activate`,
  `${BACKEND}/services/mfa-enrolment-service.ts:disable`,
  `${BACKEND}/services/mfa-enrolment-service.ts:regenerateRecoveryCodes`,
  `${BACKEND}/services/mfa-enrolment-service.ts:reset`,
  `${BACKEND}/services/mfa-enrolment-service.ts:setup`,
  `${BACKEND}/routes.public.ts:registerMfaPublicRoutes`,
  `${BACKEND}/routes.public.ts:registerVerifyRoute`,
  `${BACKEND}/services/mfa-admin-enforcement.service.ts:endUnprotectedAdminSessions`,
  `${BACKEND}/services/social-identity-service.ts:signInAdmin`,
  `${BACKEND}/services/social-identity-service.ts:signInCustomer`,
];

describe('check:command-coverage — mfa drained (#2474)', () => {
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
    expect(keys.some((key) => key.endsWith('services/mfa-enrolment-service.ts'))).toBe(true);
    expect(keys.some((key) => key.endsWith('routes.self-service.ts'))).toBe(true);
    expect(keys.some((key) => key.endsWith('routes.admin.ts'))).toBe(true);
  });

  it('holds no ledger entry for the drained units, nor any other in the module', () => {
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => DRAINED.includes(key))).toEqual([]);
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => key.startsWith(PREFIX))).toEqual([]);
  });

  it('marks each event row where it is decided', () => {
    const marked = (file: string, unit: string) => {
      const source = sources.get(`${BACKEND}/${file}`) ?? '';
      const start = source.indexOf(unit);
      expect(start, `${file}: ${unit}`).toBeGreaterThanOrEqual(0);
      return source.slice(start, start + 1500).includes('command-coverage-ignore:');
    };
    expect(marked('routes.public.ts', 'function recordSecondStepEvent')).toBe(true);
    expect(marked('services/mfa-admin-enforcement.service.ts', 'async endUnprotectedAdminSessions')).toBe(true);
  });

  it('reports nothing in the module, ledgered or not', () => {
    const verdict = judgeCommandCoverage(sources);
    expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    expect(verdict.ledgered.map((f) => `${f.filePath}:${f.method}`)).toEqual([]);
  });
});
