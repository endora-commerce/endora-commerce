import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Issue #2730 — a module that reports what uses an asset names the sentence of its own bundle beside
 * the English `label`. The library falls back to the label without a word, so a key missing from a
 * bundle, or a source that reports a reference with no key, would only show as English on a Polish
 * screen. Read from the sources and both shipped bundles of every module.
 */
const MODULES = fileURLToPath(new URL('../../../../packages/modules/', import.meta.url));

function backendSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'))
    .map((entry) => readFileSync(`${entry.parentPath}/${entry.name}`, 'utf8'));
}

const contributors = readdirSync(MODULES).flatMap((id) => {
  let sources: string[];
  try {
    sources = backendSources(`${MODULES}${id}/src/backend`);
  } catch {
    return [];
  }
  // A file that reports references: it writes a hit's `assetId` beside its `label`.
  const reporting = sources.filter((source) => /findReferences\(assetIds: string\[\]\)/.test(source));
  if (reporting.length === 0) return [];
  const keys = [...new Set(reporting.flatMap((source) => source.match(/'assetReferences\.\w+'/g) ?? []))];
  return [{ id, keys: keys.map((key) => key.slice(1, -1)).sort() }];
});

describe('the sentences naming what uses an asset (issue #2730)', () => {
  it('are written by every module that reports a reference', () => {
    expect(contributors.map(({ id }) => id).sort()).toEqual([
      'assets_library', 'blog', 'catalog', 'cms', 'crm', 'filter_landing_pages', 'megamenu', 'projects', 'tasks',
    ]);
    for (const { id, keys } of contributors) expect(keys, id).not.toEqual([]);
  });

  it.each(contributors)('$id ships each of them in English and Polish', ({ id, keys }) => {
    for (const language of ['en', 'pl']) {
      const bundle = JSON.parse(readFileSync(`${MODULES}${id}/i18n/${language}.json`, 'utf8')) as Record<string, string>;
      expect(Object.keys(bundle).filter((key) => key.startsWith('assetReferences.')).sort(), language).toEqual(keys);
    }
  });
});
