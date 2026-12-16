import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — `admin_users` is drained.
 *
 * A peer reset (`resetPassword`), a deletion (`softDelete`), a self-service
 * edit (`updateSelf`) and the `admin_users create` re-run for an existing
 * account (`restoreFromCli`) run as Commands, so the private `#audit` recorder
 * is gone with them; the erasure of an anonymised account's impersonation
 * reasons (`eraseImpersonationReasons`), which only the retention sweep starts,
 * documents its row with `command-coverage-ignore`. The start and the end of
 * an impersonation are access events, recorded where they are decided, and
 * carry the marker too. None of them is ledgered and the check reports none
 * of them.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/admin_users/';

describe('check:command-coverage — admin_users drained (#2474)', () => {
  const sources = new Map(
    MODULE_LAYOUT.moduleWalkRoots.flatMap((root) =>
      collectScannedFiles(root)
        .map((file) => [MODULE_LAYOUT.keyOf(file), file] as const)
        .filter(([key]) => key.startsWith(PREFIX))
        .map(([key, file]) => [key, readFileSync(file, 'utf8')] as const),
    ),
  );

  it('reads the module', () => {
    expect([...sources.keys()].some((key) => key.endsWith('services/admin-user-service.ts'))).toBe(true);
    expect([...sources.keys()].some((key) => key.endsWith('services/impersonation-reason-erasure.ts'))).toBe(true);
    expect([...sources.keys()].some((key) => key.endsWith('services/impersonation-service.ts'))).toBe(true);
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
