import { describe, expect, it } from 'vitest';
import {
  SettingDtoSchema,
  SettingManifestEntrySchema,
  SurfaceFlagsSchema,
  declaredSurfaceFlags,
  refuseUndeclaredWhenSettings,
  surfaceConditionHolds,
  valueSchemaForSetting,
} from './settings.js';

/**
 * `multiline` on a setting declaration — a module asks the generic Settings
 * screen for a multi-line field. It is a presentation fact about free text, so
 * the schema refuses it wherever a multi-line field could not hold the value:
 * every value type but `string`, and a `string` that is a closed list.
 */
describe('SettingManifestEntrySchema — multiline', () => {
  const base = {
    code: 'demo.footer_note',
    name: 'Footer note',
    valueType: 'string',
    defaultValue: '',
  } as const;

  it('accepts multiline: true on a string setting', () => {
    const parsed = SettingManifestEntrySchema.safeParse({ ...base, multiline: true });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.multiline).toBe(true);
  });

  it('accepts a declaration that does not mention the field, and leaves it absent', () => {
    const parsed = SettingManifestEntrySchema.safeParse(base);
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty('multiline');
  });

  it('accepts multiline: false on any value type — it asks for nothing', () => {
    const parsed = SettingManifestEntrySchema.safeParse({
      ...base,
      valueType: 'number',
      defaultValue: 1,
      multiline: false,
    });
    expect(parsed.success).toBe(true);
  });

  it.each([
    ['number', 1, {}],
    ['boolean', true, {}],
    ['json', {}, {}],
    ['string_list', [], {}],
    ['secret', '', {}],
    ['credential_ref', '', { configurationType: 'llm' }],
  ] as const)('refuses multiline: true on valueType %s, and names the field', (valueType, defaultValue, extra) => {
    const parsed = SettingManifestEntrySchema.safeParse({
      ...base,
      ...extra,
      valueType,
      defaultValue,
      multiline: true,
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['multiline']);
  });

  it('refuses multiline: true together with enumOptions, and names the field', () => {
    const parsed = SettingManifestEntrySchema.safeParse({
      ...base,
      defaultValue: 'a',
      enumOptions: ['a', 'b'],
      multiline: true,
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['multiline']);
  });
});

describe('SettingDtoSchema — multiline', () => {
  const dto = {
    id: '7e0c8de2-72e8-4d0e-bb16-7a40f87b97e1',
    code: 'demo.footer_note',
    name: 'Footer note',
    description: null,
    valueType: 'string',
    ownerModule: 'demo',
    salesChannelCodes: [],
    defaultValue: '',
    globalValue: null,
    valuesByChannel: [],
    version: '2026-10-11T10:00:00.000Z',
  };

  it('accepts the field', () => {
    expect(SettingDtoSchema.parse({ ...dto, multiline: true }).multiline).toBe(true);
    expect(SettingDtoSchema.parse({ ...dto, multiline: false }).multiline).toBe(false);
  });

  it('accepts its absence — a response from a backend that predates the field', () => {
    const parsed = SettingDtoSchema.safeParse(dto);
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty('multiline');
  });

  it('refuses a non-boolean', () => {
    expect(SettingDtoSchema.safeParse({ ...dto, multiline: 'yes' }).success).toBe(false);
  });
});

/**
 * `specs/209-quote-led-crm/` R-11 — `surfaceFlag` on a setting declaration publishes the
 * setting's global value to every admin session, so an admin surface can be conditioned on it
 * (`whenSetting`). Booleans only: a flag is a yes/no a surface is shown or hidden by.
 */
describe('SettingManifestEntrySchema — surfaceFlag', () => {
  const base = {
    code: 'demo.mode',
    name: 'Mode',
    valueType: 'boolean',
    defaultValue: false,
  } as const;

  it('accepts surfaceFlag: true on a boolean setting', () => {
    const parsed = SettingManifestEntrySchema.safeParse({ ...base, surfaceFlag: true });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.surfaceFlag).toBe(true);
  });

  it('leaves the field absent when the declaration does not mention it', () => {
    const parsed = SettingManifestEntrySchema.safeParse(base);
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty('surfaceFlag');
  });

  it.each([
    ['string', ''],
    ['number', 1],
    ['json', {}],
  ] as const)('refuses surfaceFlag: true on valueType %s, and names the field', (valueType, defaultValue) => {
    const parsed = SettingManifestEntrySchema.safeParse({ ...base, valueType, defaultValue, surfaceFlag: true });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['surfaceFlag']);
  });

  // Review (2026-12-12): an unknown flag reads as its declared default, so the default of every
  // surface flag is pinned to `false` — the one value a session without the flag can assume.
  it.each([true, undefined])('refuses surfaceFlag: true with defaultValue %s, and names the field', (defaultValue) => {
    const parsed = SettingManifestEntrySchema.safeParse({ ...base, defaultValue, surfaceFlag: true });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toContain('defaultValue');
  });
});

describe('surfaceConditionHolds — an unknown flag reads as its declared default, false', () => {
  const classic = { code: 'crm.quote_led_mode', equals: false } as const;
  const quoteLed = { code: 'crm.quote_led_mode', equals: true } as const;

  it('no condition always holds', () => {
    expect(surfaceConditionHolds(undefined, undefined)).toBe(true);
    expect(surfaceConditionHolds(null, {})).toBe(true);
  });

  it('a known flag is compared as it is', () => {
    expect(surfaceConditionHolds(classic, { 'crm.quote_led_mode': false })).toBe(true);
    expect(surfaceConditionHolds(quoteLed, { 'crm.quote_led_mode': false })).toBe(false);
    expect(surfaceConditionHolds(classic, { 'crm.quote_led_mode': true })).toBe(false);
    expect(surfaceConditionHolds(quoteLed, { 'crm.quote_led_mode': true })).toBe(true);
  });

  it.each([
    ['an empty record (flag left out: read failed, owner absent)', {}],
    ['no record at all (no surfaceFlags in the payload, presence not loaded or failed)', undefined],
    ['a reader that does not know the flag', () => undefined],
  ] as const)('%s: an equals-false surface is shown, an equals-true one hidden', (_label, flags) => {
    expect(surfaceConditionHolds(classic, flags)).toBe(true);
    expect(surfaceConditionHolds(quoteLed, flags)).toBe(false);
  });

  it('reads a flag through a reader as through a record', () => {
    expect(surfaceConditionHolds(quoteLed, (code) => (code === 'crm.quote_led_mode' ? true : undefined))).toBe(true);
  });

  it('never reads an inherited property as a flag', () => {
    expect(surfaceConditionHolds({ code: 'constructor', equals: true }, {})).toBe(false);
    expect(surfaceConditionHolds({ code: 'constructor', equals: false }, {})).toBe(true);
  });
});

describe('SurfaceFlagsSchema', () => {
  it('accepts setting codes mapped to booleans, and an empty record', () => {
    expect(SurfaceFlagsSchema.safeParse({ 'crm.quote_led_mode': true }).success).toBe(true);
    expect(SurfaceFlagsSchema.safeParse({}).success).toBe(true);
  });

  it('refuses a non-boolean value and a key that is not a setting code', () => {
    expect(SurfaceFlagsSchema.safeParse({ 'crm.quote_led_mode': 'yes' }).success).toBe(false);
    expect(SurfaceFlagsSchema.safeParse({ 'Not A Code': true }).success).toBe(false);
  });
});

describe('declaredSurfaceFlags', () => {
  const manifest = (id: string, settings: readonly Record<string, unknown>[]) => ({
    id,
    settings: { moduleCode: id, groups: [], settings: settings as never },
  });

  it('lists every boolean declared surfaceFlag: true, with its module, and nothing else', () => {
    const declared = declaredSurfaceFlags([
      manifest('crm', [
        { code: 'crm.quote_led_mode', valueType: 'boolean', surfaceFlag: true },
        { code: 'crm.other', valueType: 'boolean' },
        { code: 'crm.off', valueType: 'boolean', surfaceFlag: false },
      ]),
      { id: 'bare' },
    ]);
    expect([...declared]).toEqual([['crm.quote_led_mode', 'crm']]);
  });
});

describe('refuseUndeclaredWhenSettings — whenSetting-undeclared', () => {
  const declared = new Set(['crm.quote_led_mode']);

  it('passes a condition naming a declared flag', () => {
    expect(
      refuseUndeclaredWhenSettings([{ code: 'crm.quote_led_mode', site: 'crm nav /crm/board' }], declared),
    ).toEqual([]);
  });

  it('refuses a condition naming a setting no manifest declares as a surface flag, with the site', () => {
    const refusals = refuseUndeclaredWhenSettings(
      [
        { code: 'crm.quote_led_mode', site: 'a' },
        { code: 'crm.unknown', site: 'crm action open-quotes-board' },
      ],
      declared,
    );
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatchObject({
      kind: 'whenSetting-undeclared',
      code: 'crm.unknown',
      site: 'crm action open-quotes-board',
    });
    expect(refusals[0]?.message).toContain('surfaceFlag: true');
    expect(refusals[0]?.message).toContain('default');
  });
});

/**
 * Reference settings (`specs/208-quote-line-editing/` Q-11, Q-17) — a `string`
 * or `string_list` whose manifest declares `referenceSource` names records of
 * another module by their stable key. `settings` reads no meaning into the
 * source: it checks the shape here, and the owning module's write validator
 * checks the keys.
 */
describe('valueSchemaForSetting — reference settings', () => {
  const single = valueSchemaForSetting({ valueType: 'string', referenceSource: 'catalog.attribute' });
  const list = valueSchemaForSetting({ valueType: 'string_list', referenceSource: 'catalog.attribute' });

  it("accepts '' and a key for a single reference, and refuses a non-string or a key over 200 characters", () => {
    expect(single.safeParse('').success).toBe(true);
    expect(single.safeParse('colour').success).toBe(true);
    expect(single.safeParse('x'.repeat(200)).success).toBe(true);
    expect(single.safeParse(42).success).toBe(false);
    expect(single.safeParse(['colour']).success).toBe(false);
    expect(single.safeParse('x'.repeat(201)).success).toBe(false);
  });

  it('parses an entry without either field exactly as today', () => {
    const plain = { ...{ code: 'demo.tags', name: 'Tags' }, valueType: 'string_list', defaultValue: ['a'] };
    expect(SettingManifestEntrySchema.parse(plain)).toEqual(plain);
  });

  it('accepts [] and distinct keys for a reference list, up to 50', () => {
    expect(list.safeParse([]).success).toBe(true);
    expect(list.safeParse(['colour', 'size']).success).toBe(true);
    expect(list.safeParse(Array.from({ length: 50 }, (_, i) => `k${i}`)).success).toBe(true);
  });

  it('refuses a duplicate and names it at its position', () => {
    const parsed = list.safeParse(['colour', 'size', 'colour']);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['2']);
    expect(parsed.error?.issues[0]?.message).toContain('colour');
  });

  it('refuses an empty entry, a non-string, an entry over 200 characters and 51 entries', () => {
    expect(list.safeParse(['']).success).toBe(false);
    expect(list.safeParse([1]).success).toBe(false);
    expect(list.safeParse('colour').success).toBe(false);
    expect(list.safeParse(['x'.repeat(201)]).success).toBe(false);
    expect(list.safeParse(Array.from({ length: 51 }, (_, i) => `k${i}`)).success).toBe(false);
  });

  it('accepts a list entry of exactly 200 characters and refuses one of 201 at its position (T-A)', () => {
    expect(list.safeParse(['colour', 'x'.repeat(200)]).success).toBe(true);
    const parsed = list.safeParse(['colour', 'x'.repeat(201)]);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['1']);
  });

  it('refuses a whitespace-only or padded key, in a list and as a single key; keeps \'\' as "none" (T-B)', () => {
    for (const key of [' ', '  colour', 'colour ', '\tsize']) {
      const parsed = list.safeParse(['size_ok', key]);
      expect(parsed.success, JSON.stringify(key)).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['1']);
      expect(single.safeParse(key).success, JSON.stringify(key)).toBe(false);
    }
    expect(single.safeParse('').success).toBe(true);
  });

  it('leaves a setting without a source on its value type’s schema', () => {
    expect(valueSchemaForSetting({ valueType: 'string_list' }).safeParse(['a', 'a', '']).success).toBe(true);
    expect(valueSchemaForSetting({ valueType: 'string', referenceSource: null }).safeParse('x'.repeat(500)).success).toBe(
      true,
    );
    expect(valueSchemaForSetting({ valueType: 'number' }).safeParse(1).success).toBe(true);
  });
});

describe('SettingManifestEntrySchema — referenceSource and referenceFilter', () => {
  const base = { code: 'demo.columns', name: 'Columns' } as const;
  const paths = (input: Record<string, unknown>): string[] => {
    const parsed = SettingManifestEntrySchema.safeParse({ ...base, ...input });
    return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join('.'));
  };

  it('accepts a string_list with a source, and a string with a source and a filter', () => {
    expect(paths({ valueType: 'string_list', defaultValue: [], referenceSource: 'catalog.attribute' })).toEqual([]);
    const single = SettingManifestEntrySchema.parse({
      ...base,
      valueType: 'string',
      defaultValue: '',
      referenceSource: 'catalog.attribute',
      referenceFilter: 'single_select',
    });
    expect(single.referenceSource).toBe('catalog.attribute');
    expect(single.referenceFilter).toBe('single_select');
  });

  it('adds no value type: the closed set is unchanged', () => {
    expect(paths({ valueType: 'reference', defaultValue: '', referenceSource: 'catalog.attribute' })).toContain(
      'valueType',
    );
    expect(paths({ valueType: 'reference_list', defaultValue: [], referenceSource: 'catalog.attribute' })).toContain(
      'valueType',
    );
  });

  it.each([
    ['number', 1, {}],
    ['boolean', true, {}],
    ['json', {}, {}],
    ['secret', '', {}],
    ['credential_ref', '', { configurationType: 'llm' }],
  ] as const)('refuses referenceSource on %s', (valueType, defaultValue, extra) => {
    expect(paths({ ...extra, valueType, defaultValue, referenceSource: 'catalog.attribute' })).toEqual([
      'referenceSource',
    ]);
  });

  it('refuses referenceFilter without referenceSource', () => {
    expect(
      paths({
        valueType: 'string_list',
        defaultValue: [],
        referenceSource: 'catalog.attribute',
        referenceFilter: 'some_filter',
      }),
    ).toEqual([]);
    expect(paths({ valueType: 'string', defaultValue: '', referenceFilter: 'single_select' })).toEqual([
      'referenceFilter',
    ]);
  });

  it.each(['catalog', 'Catalog.attribute', 'catalog.', '.attribute', 'catalog.attribute.key', 'catalog attribute', ''])(
    'refuses the malformed referenceSource %j',
    (referenceSource) => {
      expect(paths({ valueType: 'string_list', defaultValue: [], referenceSource })).toContain('referenceSource');
    },
  );
});

describe('SettingDtoSchema — referenceSource and referenceFilter', () => {
  const dto = {
    id: '7e0c8de2-72e8-4d0e-bb16-7a40f87b97e1',
    code: 'demo.columns',
    name: 'Columns',
    description: null,
    valueType: 'string_list',
    ownerModule: 'demo',
    salesChannelCodes: [],
    defaultValue: [],
    globalValue: null,
    valuesByChannel: [],
    version: '2026-12-10T10:00:00.000Z',
  };

  it('carries both fields', () => {
    const parsed = SettingDtoSchema.parse({ ...dto, referenceSource: 'catalog.attribute', referenceFilter: null });
    expect(parsed.referenceSource).toBe('catalog.attribute');
    expect(parsed.referenceFilter).toBeNull();
  });

  it('accepts their absence — a reply from a backend that predates them', () => {
    const parsed = SettingDtoSchema.safeParse(dto);
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty('referenceSource');
  });
});
