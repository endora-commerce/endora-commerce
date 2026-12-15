/**
 * `specs/208-quote-line-editing/` T036 (FR-006, FR-026, FR-030, FR-032; Q-11, Q-14, Q-17) — the
 * two line settings: attribute columns on quote lines (an ordered list of attribute keys) and the
 * kind attribute (one single-select attribute key). Both are reference settings of
 * `catalog.attribute`, empty by default, labelled in both bundles.
 */
import { describe, expect, it } from 'vitest';
import { QUOTE_REQUESTS_SETTING_CODES, manifest } from '../manifest.js';
import {
  createLineSettingsReaders,
  kindAttributeFromSetting,
  lineAttributeColumnsFromSetting,
} from './services/line-settings.js';
import en from '../../i18n/en.json' with { type: 'json' };
import pl from '../../i18n/pl.json' with { type: 'json' };

const SETTING_TEXT_BUDGET = 120;
const COLUMNS = 'quote_requests.line_attribute_columns';
const KIND = 'quote_requests.kind_attribute';
const declared = (code: string) => (manifest.settings?.settings ?? []).find((s) => s.code === code);

describe('quote_requests — the line settings', () => {
  it('are named by the module’s setting codes', () => {
    expect(QUOTE_REQUESTS_SETTING_CODES).toHaveProperty('LINE_ATTRIBUTE_COLUMNS', COLUMNS);
    expect(QUOTE_REQUESTS_SETTING_CODES).toHaveProperty('KIND_ATTRIBUTE', KIND);
  });

  it('declares the columns as an ordered list of catalogue attribute keys, empty by default', () => {
    expect(declared(COLUMNS)).toMatchObject({
      groupCode: 'quote_requests',
      valueType: 'string_list',
      referenceSource: 'catalog.attribute',
      defaultValue: [],
    });
    expect(declared(COLUMNS)?.referenceFilter).toBeUndefined();
  });

  it('declares the kind attribute as one single-select catalogue attribute key, empty by default', () => {
    expect(declared(KIND)).toMatchObject({
      groupCode: 'quote_requests',
      valueType: 'string',
      referenceSource: 'catalog.attribute',
      referenceFilter: 'single_select',
      defaultValue: '',
    });
  });

  // Hidden until the quote line table that reads them ships (tasks T036 note): the H1/D2 PR that
  // adds their consumer un-hides them and turns this back into a visibility assertion.
  it.each([COLUMNS, KIND])('%s ships hidden, with no permission of its own', (code) => {
    expect(declared(code)?.hidden).toBe(true);
    expect(declared(code)?.readPermission).toBeUndefined();
    expect(declared(code)?.writePermission).toBeUndefined();
  });

  it.each([COLUMNS, KIND])('%s declares the same name and description as the English bundle', (code) => {
    const labels = en as Record<string, string>;
    expect(declared(code)?.name).toBe(labels[`settingLabels.${code}.name`]);
    expect(declared(code)?.description).toBe(labels[`settingLabels.${code}.description`]);
  });

  it.each([
    ['en', en, COLUMNS],
    ['en', en, KIND],
    ['pl', pl, COLUMNS],
    ['pl', pl, KIND],
  ] as const)(`is labelled in the %s bundle (%s), each text within ${SETTING_TEXT_BUDGET} characters`, (_l, bundle, code) => {
    const labels = bundle as Record<string, string>;
    for (const key of [`settingLabels.${code}.name`, `settingLabels.${code}.description`]) {
      expect(labels[key], key).toBeTruthy();
      expect(labels[key]!.length, key).toBeLessThanOrEqual(SETTING_TEXT_BUDGET);
    }
  });

  it('warns in the columns description that every admin handling quotes sees the values (Q-14)', () => {
    expect((en as Record<string, string>)[`settingLabels.${COLUMNS}.description`]).toMatch(
      /every admin who handles quotes.*without catalogue access/i,
    );
    expect((pl as Record<string, string>)[`settingLabels.${COLUMNS}.description`]).toMatch(
      /każdy administrator.*bez dostępu do katalogu/i,
    );
  });
});

describe('the line settings readers', () => {
  it('resolveLineAttributeColumns: returns the stored keys in the stored order', () => {
    expect(lineAttributeColumnsFromSetting(['size', 'colour', 'weight'])).toEqual(['size', 'colour', 'weight']);
  });

  it('resolveLineAttributeColumns: reads anything that is not a list of keys as no columns', () => {
    expect(lineAttributeColumnsFromSetting([])).toEqual([]);
    expect(lineAttributeColumnsFromSetting(null)).toEqual([]);
    expect(lineAttributeColumnsFromSetting('size')).toEqual([]);
    expect(lineAttributeColumnsFromSetting(['size', 3, '', 'size', 'colour'])).toEqual(['size', 'colour']);
  });

  it('resolveKindAttribute: returns the stored key, and \'\' by default or for anything else', () => {
    expect(kindAttributeFromSetting('colour')).toBe('colour');
    expect(kindAttributeFromSetting('')).toBe('');
    expect(kindAttributeFromSetting(undefined)).toBe('');
    expect(kindAttributeFromSetting(['colour'])).toBe('');
  });
});

describe('createLineSettingsReaders', () => {
  it('reads both settings platform-wide (salesChannelId null), never through a channel', async () => {
    const calls: Array<[string, string | null]> = [];
    const readers = createLineSettingsReaders({
      get: async <T,>(code: string, channel: string | null): Promise<T> => {
        calls.push([code, channel]);
        return (code === 'quote_requests.kind_attribute' ? 'kind' : ['b', 'a']) as T;
      },
    });
    expect(await readers.lineAttributeColumns()).toEqual(['b', 'a']);
    expect(await readers.kindAttribute()).toBe('kind');
    expect(calls).toEqual([
      ['quote_requests.line_attribute_columns', null],
      ['quote_requests.kind_attribute', null],
    ]);
  });
});
