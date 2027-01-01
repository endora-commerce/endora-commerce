import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES } from '@endora-commerce/contracts/platform-language';
import coreEn from '../../../modules/_i18n/i18n/en.json' with { type: 'json' };
import corePl from '../../../modules/_i18n/i18n/pl.json' with { type: 'json' };
import { SECTION_PRESET_COPY, sectionPresetCopyFromBundle } from './section-preset-copy.js';

/**
 * Issue #2557 — the placeholder copy a section preset inserts is content in the
 * content language being edited, and every language enabled on the Languages
 * screen is one. Its texts live in the `core` bundle under
 * `pageBuilder.contentDefaults.sectionPresets.*`, so a German page gets the
 * German copy an operator wrote there. The per-language table stays the answer
 * for a key the bundle does not answer.
 */

/** Every string of a copy row, by its dotted path. */
function leaves(value: unknown, path = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[path, value]];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    leaves(child, path ? `${path}.${key}` : key),
  );
}

describe('section preset copy from the core bundle (#2557)', () => {
  const core = { en: coreEn as Record<string, string>, pl: corePl as Record<string, string> };

  it('asks the bundle for one core key per string of the copy', () => {
    const keys: string[] = [];
    sectionPresetCopyFromBundle((key) => {
      keys.push(key);
      return `core.${key}`;
    }, 'en');
    expect(keys).toContain('pageBuilder.contentDefaults.sectionPresets.hero.title');
    expect(keys).toContain('pageBuilder.contentDefaults.sectionPresets.downloads.files.2.subtitle');
    expect(keys).toHaveLength(leaves(SECTION_PRESET_COPY.en).length);
  });

  it.each(SUPPORTED_LANGUAGES)('the shipped %s core bundle holds the copy, equal to the table', (language) => {
    for (const [path, value] of leaves(SECTION_PRESET_COPY[language])) {
      expect(core[language][`pageBuilder.contentDefaults.sectionPresets.${path}`], path).toBe(value);
    }
  });

  it('builds the copy from what the bundle answers in the content language', () => {
    const german: Record<string, string> = {
      'pageBuilder.contentDefaults.sectionPresets.hero.title': 'Eine klare Überschrift für diese Seite',
      'pageBuilder.contentDefaults.sectionPresets.featureGrid.items.1.title': 'Zuverlässigkeit',
    };
    const copy = sectionPresetCopyFromBundle((key) => german[key] ?? `core.${key}`, 'de-DE');
    expect(copy.hero.title).toBe('Eine klare Überschrift für diese Seite');
    expect(copy.featureGrid.items[1].title).toBe('Zuverlässigkeit');
    // A key the bundle leaves as its placeholder is the table's, in the table's row for the language.
    expect(copy.hero.eyebrow).toBe(SECTION_PRESET_COPY.en.hero.eyebrow);
    expect(copy.featureGrid.items).toHaveLength(3);
    expect(copy.downloads.files).toHaveLength(3);
  });

  it('keeps the table row of the content language for every key the bundle does not answer', () => {
    expect(sectionPresetCopyFromBundle(() => '', 'pl-PL')).toEqual(SECTION_PRESET_COPY.pl);
  });
});
