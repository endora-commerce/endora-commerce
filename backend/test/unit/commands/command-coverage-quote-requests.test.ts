import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — `quote_requests` is drained: the buyer's draft edit, their answer
 * to an offer and their conversion to a basket, and the operator's *Prepare
 * customer basket*, run as the Commands `quote_request.patch_draft`,
 * `.respond_to_revision`, `.convert_to_order` and `.prepare_customer_basket`,
 * and the two services' private `#audit` helpers are gone. The module holds no
 * ledger entry and the check reports nothing in it, ledgered or not.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/quote_requests/';

describe('check:command-coverage — quote_requests drained (#2474)', () => {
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
    expect(keys.some((key) => key.endsWith('services/rfq-service.ts'))).toBe(true);
    expect(keys.some((key) => key.endsWith('services/rfq-admin-service.ts'))).toBe(true);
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
