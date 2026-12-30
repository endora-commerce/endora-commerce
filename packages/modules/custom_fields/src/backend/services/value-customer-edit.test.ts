import { describe, expect, it, vi } from 'vitest';
import type { CustomFieldInputSurface, SupportedEntityType } from '@endora-commerce/contracts';
import {
  CustomFieldValidationError,
  CustomFieldValueService,
  type DefinitionSource,
} from './custom-field-value.service.js';
import type { CachedDefinition } from './custom-field-definitions-cache.js';

/**
 * The buyer's edit of an existing record's custom fields on an input surface
 * (`organization.account`): `validateAndMergeForCustomerInput`, and the read
 * that tells the buyer which fields they see and which they may edit,
 * `describeForCustomer`. No database: the definition source is stubbed.
 *
 * Unlike `validateForCustomerInput` (a record being created), the edit merges
 * into the stored bag and judges `required` only for the keys the patch names,
 * so an empty open field the buyer did not touch, or any internal one, never
 * blocks their save.
 */

const SURFACE = 'organization.account' as const satisfies CustomFieldInputSurface;

type DefLite = {
  key: string;
  valueType: string;
  required?: boolean;
  /** Open on `organization.account`; default true. */
  open?: boolean;
  audience?: 'customer' | 'internal';
  options?: Array<{ value: string; labelDefault?: string; label?: Record<string, string>; sortOrder?: number }>;
  labelDefault?: string;
  label?: Record<string, string>;
  sortOrder?: number;
  /** Feature 223 — marked as a web address. */
  webAddress?: boolean;
};

function cached(defs: DefLite[]): CachedDefinition[] {
  return defs.map((d) => ({
    definition: {
      key: d.key,
      valueType: d.valueType,
      required: d.required ?? false,
      audience: d.audience ?? 'customer',
      customerInput: d.open === false ? ['organization.register'] : [SURFACE],
      adminAccess: 'edit',
      labelDefault: d.labelDefault ?? d.key,
      label: d.label ?? {},
      sortOrder: d.sortOrder ?? 0,
      webAddress: d.webAddress ?? false,
    } as unknown as CachedDefinition['definition'],
    options: (d.options ?? []).map(
      (o, index) =>
        ({
          value: o.value,
          labelDefault: o.labelDefault ?? o.value,
          label: o.label ?? {},
          sortOrder: o.sortOrder ?? index,
        }) as unknown as CachedDefinition['options'][number],
    ),
  }));
}

function source(byType: Partial<Record<SupportedEntityType, DefLite[]>>): DefinitionSource & {
  listForEntity: ReturnType<typeof vi.fn>;
} {
  return {
    listForEntity: vi.fn(async (entityType: SupportedEntityType) => cached(byType[entityType] ?? [])),
  };
}

async function refused(promise: Promise<unknown>): Promise<CustomFieldValidationError['errors']> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(CustomFieldValidationError);
  return (error as CustomFieldValidationError).errors;
}

describe('validateAndMergeForCustomerInput — keys that are not open', () => {
  it('refuses a key not open on the surface with not_open_for_input, naming it', async () => {
    const s = new CustomFieldValueService(
      source({ organization: [{ key: 'industry', valueType: 'text', open: false }] }),
    );
    const errors = await refused(
      s.validateAndMergeForCustomerInput('organization', {}, { industry: 'retail' }, SURFACE),
    );
    expect(errors).toEqual([expect.objectContaining({ field: 'industry', code: 'not_open_for_input' })]);
  });

  it('refuses an internal, a page_builder and an unknown key alike', async () => {
    const s = new CustomFieldValueService(
      source({
        organization: [
          { key: 'credit_note', valueType: 'text', audience: 'internal' },
          { key: 'about', valueType: 'page_builder' },
        ],
      }),
    );
    const errors = await refused(
      s.validateAndMergeForCustomerInput('organization', {}, { credit_note: 'x', about: 'x', nonsense: 'x' }, SURFACE),
    );
    expect(errors.map((e) => [e.field, e.code])).toEqual([
      ['credit_note', 'not_open_for_input'],
      ['about', 'not_open_for_input'],
      ['nonsense', 'not_open_for_input'],
    ]);
  });

  it('refuses 51 keys with too_many_keys before reading any definition', async () => {
    const src = source({ organization: [] });
    const s = new CustomFieldValueService(src);
    const patch = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, 'x']));
    const errors = await refused(s.validateAndMergeForCustomerInput('organization', {}, patch, SURFACE));
    expect(errors).toEqual([expect.objectContaining({ field: 'organization', code: 'too_many_keys' })]);
    expect(src.listForEntity).not.toHaveBeenCalled();
  });
});

describe('validateAndMergeForCustomerInput — the merge', () => {
  it('keeps every stored key the patch does not name, internal and dormant ones included', async () => {
    const s = new CustomFieldValueService(
      source({
        organization: [
          { key: 'industry', valueType: 'text' },
          { key: 'ksef_type', valueType: 'text' },
          { key: 'risk', valueType: 'text', audience: 'internal' },
        ],
      }),
    );
    const merged = await s.validateAndMergeForCustomerInput(
      'organization',
      { industry: 'retail', ksef_type: 'B2B', risk: 'low', retired_key: 'kept' },
      { industry: 'wholesale' },
      SURFACE,
    );
    expect(merged).toEqual({ industry: 'wholesale', ksef_type: 'B2B', risk: 'low', retired_key: 'kept' });
  });

  it('coerces and trims like the registration validator', async () => {
    const s = new CustomFieldValueService(
      source({
        organization: [
          { key: 'industry', valueType: 'text' },
          { key: 'employees', valueType: 'number' },
          { key: 'segment', valueType: 'select', options: [{ value: 'a' }, { value: 'b' }] },
        ],
      }),
    );
    const merged = await s.validateAndMergeForCustomerInput(
      'organization',
      {},
      { industry: '  retail  ', employees: '12', segment: 'b' },
      SURFACE,
    );
    expect(merged).toEqual({ industry: 'retail', employees: 12, segment: 'b' });
  });

  it('refuses a value of the wrong shape and text over 1 000 characters', async () => {
    const s = new CustomFieldValueService(
      source({
        organization: [
          { key: 'segment', valueType: 'select', options: [{ value: 'a' }] },
          { key: 'note', valueType: 'text' },
        ],
      }),
    );
    const errors = await refused(
      s.validateAndMergeForCustomerInput('organization', {}, { segment: 'zzz', note: 'x'.repeat(1001) }, SURFACE),
    );
    expect(errors.map((e) => [e.field, e.code])).toEqual([
      ['segment', 'unknown_option'],
      ['note', 'out_of_range'],
    ]);
  });

  it('does not mutate the stored bag it is given', async () => {
    const s = new CustomFieldValueService(source({ organization: [{ key: 'industry', valueType: 'text' }] }));
    const current = { industry: 'retail' };
    await s.validateAndMergeForCustomerInput('organization', current, { industry: 'wholesale' }, SURFACE);
    expect(current).toEqual({ industry: 'retail' });
  });
});

describe('validateAndMergeForCustomerInput — required, only for the keys the patch names', () => {
  it('clears an optional field on an empty value, whitespace-only text included', async () => {
    const s = new CustomFieldValueService(
      source({ organization: [{ key: 'industry', valueType: 'text' }, { key: 'segment', valueType: 'text' }] }),
    );
    const merged = await s.validateAndMergeForCustomerInput(
      'organization',
      { industry: 'retail', segment: 'x' },
      { industry: '   ', segment: null },
      SURFACE,
    );
    expect(merged).toEqual({});
  });

  it('refuses an empty value for a required open field', async () => {
    const s = new CustomFieldValueService(
      source({ organization: [{ key: 'tax_payer', valueType: 'text', required: true }] }),
    );
    const errors = await refused(
      s.validateAndMergeForCustomerInput('organization', { tax_payer: 'PL1' }, { tax_payer: '' }, SURFACE),
    );
    expect(errors).toEqual([expect.objectContaining({ field: 'tax_payer', code: 'missing_required' })]);
  });

  it('does not judge a required open field the patch does not name, even when it is empty', async () => {
    const s = new CustomFieldValueService(
      source({
        organization: [
          { key: 'industry', valueType: 'text' },
          { key: 'tax_payer', valueType: 'text', required: true },
        ],
      }),
    );
    const merged = await s.validateAndMergeForCustomerInput('organization', {}, { industry: 'retail' }, SURFACE);
    expect(merged).toEqual({ industry: 'retail' });
  });

  it('never judges a required internal field, nor one open only at registration', async () => {
    const s = new CustomFieldValueService(
      source({
        organization: [
          { key: 'industry', valueType: 'text' },
          { key: 'risk', valueType: 'text', required: true, audience: 'internal' },
          { key: 'source', valueType: 'text', required: true, open: false },
        ],
      }),
    );
    const merged = await s.validateAndMergeForCustomerInput('organization', {}, { industry: 'retail' }, SURFACE);
    expect(merged).toEqual({ industry: 'retail' });
  });

  it('answers the stored bag unchanged for an empty or absent patch', async () => {
    const s = new CustomFieldValueService(
      source({ organization: [{ key: 'tax_payer', valueType: 'text', required: true }] }),
    );
    expect(await s.validateAndMergeForCustomerInput('organization', { risk: 'low' }, undefined, SURFACE)).toEqual({
      risk: 'low',
    });
    expect(await s.validateAndMergeForCustomerInput('organization', { risk: 'low' }, {}, SURFACE)).toEqual({
      risk: 'low',
    });
  });

  it('words its refusals in the reader\'s language, like the registration validator', async () => {
    const translate = vi.fn(async (key: string) => (key === 'customFields.valueError.missing_required' ? 'Pole wymagane.' : null));
    const s = new CustomFieldValueService(
      source({ organization: [{ key: 'tax_payer', valueType: 'text', required: true }] }),
      translate,
    );
    const errors = await refused(
      s.validateAndMergeForCustomerInput('organization', {}, { tax_payer: ' ' }, SURFACE, 'pl'),
    );
    expect(errors).toEqual([{ field: 'tax_payer', code: 'missing_required', message: 'Pole wymagane.' }]);
  });
});

describe('validateAndMergeForCustomerInput — a field marked as a web address (feature 223)', () => {
  it('words the refusal of a value that is not an address with the address rule, not the general sentence', async () => {
    const translate = vi.fn(async (key: string) => (key === 'customFields.valueError.web_address' ? 'Adres.' : 'Ogólne.'));
    const s = new CustomFieldValueService(
      source({ organization: [{ key: 'site', valueType: 'text', webAddress: true }] }),
      translate,
    );
    const errors = await refused(
      s.validateAndMergeForCustomerInput('organization', {}, { site: 'https://user@shop.example' }, SURFACE, 'pl'),
    );
    expect(errors).toEqual([{ field: 'site', code: 'wrong_type', message: 'Adres.' }]);
  });
});

describe('describeForCustomer', () => {
  const defs: DefLite[] = [
    {
      key: 'ksef_type',
      valueType: 'select',
      sortOrder: 2,
      labelDefault: 'KSeF invoice type',
      label: { pl: 'Typ faktury KSeF' },
      options: [
        { value: 'b2c', labelDefault: 'B2C', sortOrder: 1 },
        { value: 'b2b', labelDefault: 'B2B', label: { pl: 'Firmowa' }, sortOrder: 0 },
      ],
    },
    { key: 'industry', valueType: 'text', sortOrder: 1, labelDefault: 'Industry', open: false },
    { key: 'risk', valueType: 'text', audience: 'internal' },
    { key: 'about', valueType: 'page_builder' },
  ];

  it('answers the customer-audience fields in display order, each with its value and whether it is open', async () => {
    const s = new CustomFieldValueService(source({ organization: defs }));
    const fields = await s.describeForCustomer(
      'organization',
      { ksef_type: 'b2b', risk: 'high', about: { content: [] } },
      SURFACE,
      'pl',
    );
    expect(fields).toEqual([
      {
        key: 'industry',
        valueType: 'text',
        required: false,
        label: 'Industry',
        options: [],
        sortOrder: 1,
        value: null,
        open: false,
      },
      {
        key: 'ksef_type',
        valueType: 'select',
        required: false,
        label: 'Typ faktury KSeF',
        options: [
          { value: 'b2b', label: 'Firmowa' },
          { value: 'b2c', label: 'B2C' },
        ],
        sortOrder: 2,
        value: 'b2b',
        open: true,
      },
    ]);
  });

  it('never answers an internal or a page_builder field, nor its value', async () => {
    const s = new CustomFieldValueService(source({ organization: defs }));
    const fields = await s.describeForCustomer('organization', { risk: 'high' }, SURFACE, 'en');
    expect(fields.map((f) => f.key)).toEqual(['industry', 'ksef_type']);
    expect(JSON.stringify(fields)).not.toContain('high');
  });
});
