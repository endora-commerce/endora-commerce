import { describe, expect, it } from 'vitest';
import {
  SettingDtoSchema,
  SettingManifestEntrySchema,
  SurfaceFlagsSchema,
  declaredSurfaceFlags,
  refuseUndeclaredWhenSettings,
  surfaceConditionHolds,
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
