import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — the `api_keys` operator writes are drained: issuing and
 * revoking a key run as the `api_key.create` and `api_key.revoke` Commands, so
 * neither they nor their private `#audit` helper hold a ledger entry or are
 * reported.
 *
 * What stays is the gates' own row in `plugin.ts` — the `api_key.out_of_scope`
 * and `api_key.not_bound` entries written when a key is refused. Those record
 * no data change, and whether they belong in the audit log as written is the
 * owner's call (#2474, *judge*), so the entry stays ledgered until it is made.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/api_keys/';
const GATE_ROWS = 'packages/modules/api_keys/src/backend/plugin.ts:integrationsModule';

describe('check:command-coverage — api_keys operator writes drained (#2474)', () => {
  const sources = new Map(
    MODULE_LAYOUT.moduleWalkRoots.flatMap((root) =>
      collectScannedFiles(root)
        .map((file) => [MODULE_LAYOUT.keyOf(file), file] as const)
        .filter(([key]) => key.startsWith(PREFIX))
        .map(([key, file]) => [key, readFileSync(file, 'utf8')] as const),
    ),
  );

  it('reads the module', () => {
    expect([...sources.keys()].some((key) => key.endsWith('services/api-key-service.ts'))).toBe(true);
  });

  it('holds only the gates’ refusal rows in the ledger for the module', () => {
    expect(Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => key.startsWith(PREFIX))).toEqual([
      GATE_ROWS,
    ]);
  });

  it('reports no hand-written audit site in the service, and only the ledgered gate rows in the module', () => {
    const verdict = judgeCommandCoverage(sources);
    expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    expect(verdict.ledgered.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([
      `${GATE_ROWS} → hand-written-audit`,
    ]);
  });
});
