import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { closedSets, readContractTree } from '../../../scripts/lib/contract-surface.js';

/**
 * `specs/214-category-url-keys/` (issue #2670, owner ruling D-307) — the import report's warning
 * kinds are a closed set born `@extensible` in the grammar `check:release-intent` reads (D-302),
 * so a kind added in a later release is licensed for the ports that return the report.
 */
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const { sets, malformed } = closedSets(readContractTree(repoRoot));
const FILE = 'packages/contracts/src/import-export.ts';
const setOf = (alias: string) => [...sets.values()].find((set) => set.file === FILE && set.alias === alias);

describe('214 — BulkImportWarningKind is an extensible closed set (contract-surface.md § Closed sets)', () => {
  it('holds the three kinds and states how a consumer handles one it does not know', () => {
    expect(setOf('BulkImportWarningKind')?.members).toEqual([
      'unmapped_locale',
      'url_key_shadows_redirect',
      'stock_counted_per_variant',
    ]);
    expect(setOf('BulkImportWarningKind')?.handling).toBe(
      'show the row and column it names, otherwise a generic warning, and ignore fields you do not know',
    );
  });

  it('no @extensible tag in import-export.ts is malformed or off a closed set', () => {
    expect(malformed.filter((finding) => JSON.stringify(finding).includes(FILE))).toEqual([]);
  });
});
