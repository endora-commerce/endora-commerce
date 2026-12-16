import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — the `carts` abandonment sweep is drained. Its `abandonment_swept`
 * rows are written by the scheduled sweep (and the `carts abandonment-sweep`
 * command that runs the same pass), with no operator and no Command in scope, so
 * the row-writing call carries a `command-coverage-ignore` saying so. The file
 * holds no ledger entry and the check reports nothing in it, ledgered or not.
 * The module's other sites are drained separately and are not asserted here.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const FILE = 'packages/modules/carts/src/backend/services/cart-abandonment-worker.ts';

describe('check:command-coverage — carts abandonment sweep drained (#2474)', () => {
  const sources = new Map(
    MODULE_LAYOUT.moduleWalkRoots.flatMap((root) =>
      collectScannedFiles(root)
        .map((file) => [MODULE_LAYOUT.keyOf(file), file] as const)
        .filter(([key]) => key === FILE)
        .map(([key, file]) => [key, readFileSync(file, 'utf8')] as const),
    ),
  );

  it('reads the file', () => {
    expect([...sources.keys()]).toEqual([FILE]);
  });

  it('holds no ledger entry for the file', () => {
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => key.startsWith(`${FILE}:`))).toEqual([]);
  });

  it('reports no hand-written audit site in the file, ledgered or not', () => {
    const verdict = judgeCommandCoverage(sources, {});
    expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    expect(verdict.ledgered.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
  });
});
