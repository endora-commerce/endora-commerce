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
 * None of these units is ledgered or reported any more. The module's sign-in
 * event rows — the second step, the federated sign-in and the sessions a new
 * requirement ends — are not this change's, so they stay ledgered.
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
];
const STILL_LEDGERED = [
  `${BACKEND}/routes.public.ts:registerMfaPublicRoutes`,
  `${BACKEND}/routes.public.ts:registerVerifyRoute`,
  `${BACKEND}/services/mfa-admin-enforcement.service.ts:endUnprotectedAdminSessions`,
  `${BACKEND}/services/social-identity-service.ts:signInAdmin`,
  `${BACKEND}/services/social-identity-service.ts:signInCustomer`,
].sort();

describe('check:command-coverage — mfa enrolment writes drained (#2474)', () => {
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

  it('holds no ledger entry for the drained units, and only the sign-in event rows remain', () => {
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => DRAINED.includes(key))).toEqual([]);
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => key.startsWith(PREFIX)).sort()).toEqual(
      STILL_LEDGERED,
    );
  });

  it('reports none of the drained units, and nothing blocking in the module', () => {
    const verdict = judgeCommandCoverage(sources);
    expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    expect(verdict.ledgered.map((f) => `${f.filePath}:${f.method}`).sort()).toEqual(STILL_LEDGERED);
  });
});
