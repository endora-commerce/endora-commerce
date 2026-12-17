import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — the catalog's hand-written audit-log rows are drained:
 *
 * - the admin routes for attachment types, gallery items, packaging units, product links,
 *   grouped items, bundle slots and bundle slot options wrote a second row beside the
 *   entry their service's Command already records; those rows, and the route file's
 *   `auditEmit` helper that wrote them, are gone;
 * - a bulk edit's summary (`product.bulk_update` about the run) is its own Command, run
 *   after the per-product Commands, instead of a row the service wrote by hand.
 *
 * No catalog unit is ledgered or reported.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/catalog/';

describe('check:command-coverage — catalog drained (#2474)', () => {
  const sources = new Map(
    MODULE_LAYOUT.moduleWalkRoots.flatMap((root) =>
      collectScannedFiles(root)
        .map((file) => [MODULE_LAYOUT.keyOf(file), file] as const)
        .filter(([key]) => key.startsWith(PREFIX))
        .map(([key, file]) => [key, readFileSync(file, 'utf8')] as const),
    ),
  );

  it('reads the module', () => {
    for (const file of ['routes.admin.ts', 'services/catalog-bulk-update.service.ts']) {
      expect([...sources.keys()].some((key) => key.endsWith(`src/backend/${file}`))).toBe(true);
    }
  });

  it('holds no ledger entry for the module', () => {
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => key.startsWith(PREFIX))).toEqual([]);
  });

  it('reports nothing in the module, and ledgers nothing', () => {
    const verdict = judgeCommandCoverage(sources);
    expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    expect(verdict.ledgered.map((f) => `${f.filePath}:${f.method}`)).toEqual([]);
  });
});
