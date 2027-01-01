import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — `tasks` is drained: its hand-written audit sites write rows
 * about other objects on the parent Command's transaction — such as each Task
 * moved off a removed status or priority (`tasks.status.delete`,
 * `tasks.priority.delete`) — and each carries a `command-coverage-ignore`
 * saying so. Each relative reminder moved or removed with the due date is a
 * child Command since #2535. The module holds no ledger entry and the check
 * reports nothing in it, ledgered or not.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/tasks/';

describe('check:command-coverage — tasks drained (#2474)', () => {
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
    expect(keys.some((key) => key.endsWith('services/reminder-schedule.ts'))).toBe(true);
    expect(keys.some((key) => key.endsWith('services/task-reassignment.ts'))).toBe(true);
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
