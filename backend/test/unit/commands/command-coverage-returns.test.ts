import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — `returns` is drained: its hand-written audit sites — the
 * workflow configuration (statuses, transitions, reasons, return delivery
 * methods), a case's status transition, the choice of a return delivery method,
 * a return shipment's create and receive, a settlement, and the four private
 * audit helpers — run as Commands, so the module holds no ledger entry and the
 * check reports nothing in it, ledgered or not.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/returns/';

describe('check:command-coverage — returns drained (#2474)', () => {
  const sources = new Map(
    MODULE_LAYOUT.moduleWalkRoots.flatMap((root) =>
      collectScannedFiles(root)
        .map((file) => [MODULE_LAYOUT.keyOf(file), file] as const)
        .filter(([key]) => key.startsWith(PREFIX))
        .map(([key, file]) => [key, readFileSync(file, 'utf8')] as const),
    ),
  );

  it('reads the module', () => {
    for (const service of [
      'return-delivery-method-service.ts',
      'return-reason-service.ts',
      'return-settlement-service.ts',
      'return-shipment-service.ts',
      'return-status-graph-service.ts',
      'return-transition-service.ts',
    ]) {
      expect([...sources.keys()].some((key) => key.endsWith(`services/${service}`))).toBe(true);
    }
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
