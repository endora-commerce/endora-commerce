import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBundleKeywords } from '@endora-commerce/contracts';
import { manifest } from '../manifest.js';

/**
 * The import/export centre's palette entry (`specs/216-seo-metadata-import-export/` FR-051,
 * `contracts/admin-api.md` §3): the centre, where the SEO metadata sheet is imported and exported,
 * is found by "SEO import", "SEO export" and "meta". English words are in the manifest; the Polish
 * ones in `pl.json` under the action's `keywordsKey`, with the matching English entry in `en.json`
 * (`specs/conventions/module-admin-surfaces.md`, palette item 3).
 *
 * Under `backend/` rather than beside `manifest.ts`: only the manifest is published at the
 * package's root subpath, and `manifests:generate` refuses a sibling file there.
 */
describe('import_export manifest — palette keywords', () => {
  const action = manifest.actions?.find((a) => a.id === 'open-import-export-center');
  const bundle = (language: 'en' | 'pl'): Record<string, string> =>
    JSON.parse(
      readFileSync(new URL(`../../i18n/${language}.json`, import.meta.url), 'utf8'),
    ) as Record<string, string>;

  it('opens the centre for the words of an SEO import or export', () => {
    for (const word of ['seo import', 'seo export', 'meta']) {
      expect(action?.keywords).toContain(word);
    }
    const key = action?.keywordsKey ?? '';
    expect(key).toBe('actions.openCenter.keywords');
    const polish = parseBundleKeywords(bundle('pl')[key] ?? '');
    for (const word of ['import SEO', 'eksport SEO', 'metadane']) expect(polish).toContain(word);
    const english = parseBundleKeywords(bundle('en')[key] ?? '');
    for (const word of ['SEO import', 'SEO export', 'metadata']) expect(english).toContain(word);
  });

  it('keeps the words it was found by before', () => {
    for (const word of ['import', 'export', 'center', 'profile', 'mapping']) {
      expect(action?.keywords).toContain(word);
    }
  });
});
