import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — `admin_users` is drained outside `impersonation-service.ts`.
 *
 * A peer reset (`resetPassword`), a deletion (`softDelete`), a self-service
 * edit (`updateSelf`) and the `admin_users create` re-run for an existing
 * account (`restoreFromCli`) run as Commands, so the private `#audit` recorder
 * is gone with them; the erasure of an anonymised account's impersonation
 * reasons (`eraseImpersonationReasons`), which only the retention sweep starts,
 * documents its row with `command-coverage-ignore`. None of them is ledgered
 * and the check reports none of them.
 *
 * `impersonation-service.ts` is left out on purpose: its `start` and `end`
 * drain separately.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/admin_users/';
const DRAINS_SEPARATELY = `${PREFIX}src/backend/services/impersonation-service.ts`;

const outsideImpersonationService = (key: string): boolean =>
  key.startsWith(PREFIX) && !key.startsWith(`${DRAINS_SEPARATELY}:`) && key !== DRAINS_SEPARATELY;

describe('check:command-coverage — admin_users drained (#2474)', () => {
  const sources = new Map(
    MODULE_LAYOUT.moduleWalkRoots.flatMap((root) =>
      collectScannedFiles(root)
        .map((file) => [MODULE_LAYOUT.keyOf(file), file] as const)
        .filter(([key]) => key.startsWith(PREFIX) && key !== DRAINS_SEPARATELY)
        .map(([key, file]) => [key, readFileSync(file, 'utf8')] as const),
    ),
  );

  it('reads the module', () => {
    expect([...sources.keys()].some((key) => key.endsWith('services/admin-user-service.ts'))).toBe(true);
    expect([...sources.keys()].some((key) => key.endsWith('services/impersonation-reason-erasure.ts'))).toBe(true);
  });

  it('holds no ledger entry for the module outside impersonation-service.ts', () => {
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter(outsideImpersonationService)).toEqual([]);
  });

  it('reports no hand-written audit site in the module outside impersonation-service.ts, ledgered or not', () => {
    const verdict = judgeCommandCoverage(sources);
    expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    expect(verdict.ledgered.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
  });
});
