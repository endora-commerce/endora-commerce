import { describe, expect, it } from 'vitest';
import * as cf from './custom-fields.js';

/**
 * `specs/157-custom-fields-list-filters/contracts/list-filter-api.md` §1 — the
 * custom-field filter shapes, their caps, the query parameter, the `listFilter`
 * attribute, the list-filter field DTO and the unavailable-filter guard.
 */

const UUID = '0b8f5f0e-2a0e-4f55-8a53-0f3f7cbe0a01';
const NOW = '2026-10-19T10:00:00.000Z';

function accepts(schema: { safeParse(v: unknown): { success: boolean } }, value: unknown): void {
  expect(schema.safeParse(value).success).toBe(true);
}

function rejects(schema: { safeParse(v: unknown): { success: boolean } }, value: unknown): void {
  expect(schema.safeParse(value).success).toBe(false);
}

function values(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`);
}

describe('§1.2 customFieldFilterSchema', () => {
  it('accepts each operator alone', () => {
    for (const filter of [
      { contains: 'abc' },
      { in: ['a'] },
      { is: true },
      { min: '1' },
      { max: '2' },
      { from: '2026-01-01' },
      { to: '2026-12-31' },
    ]) {
      accepts(cf.customFieldFilterSchema, filter);
    }
  });

  it('rejects an unknown operator', () => {
    rejects(cf.customFieldFilterSchema, { like: 'x' });
  });

  it('trims `contains` and bounds it 1-200', () => {
    expect(cf.customFieldFilterSchema.parse({ contains: '  abc  ' }).contains).toBe('abc');
    rejects(cf.customFieldFilterSchema, { contains: '   ' });
    accepts(cf.customFieldFilterSchema, { contains: 'x'.repeat(200) });
    rejects(cf.customFieldFilterSchema, { contains: 'x'.repeat(201) });
  });

  it('bounds `in` to 1-50 entries of 1-200 characters', () => {
    rejects(cf.customFieldFilterSchema, { in: [] });
    accepts(cf.customFieldFilterSchema, { in: values('v', 50) });
    rejects(cf.customFieldFilterSchema, { in: values('v', 51) });
    rejects(cf.customFieldFilterSchema, { in: [''] });
    accepts(cf.customFieldFilterSchema, { in: ['x'.repeat(200)] });
    rejects(cf.customFieldFilterSchema, { in: ['x'.repeat(201)] });
  });

  it('reads `min` / `max` as decimal strings', () => {
    rejects(cf.customFieldFilterSchema, { min: 'ten' });
    rejects(cf.customFieldFilterSchema, { max: 'ten' });
    accepts(cf.customFieldFilterSchema, { min: '-12.5' });
    accepts(cf.customFieldFilterSchema, { max: '-12.5' });
  });

  it('reads `from` / `to` as calendar dates', () => {
    rejects(cf.customFieldFilterSchema, { from: '2026-02-30' });
    rejects(cf.customFieldFilterSchema, { to: '2026-02-30' });
  });
});

describe('§1.2 customFieldFiltersSchema', () => {
  it('refuses a key the definition key grammar refuses', () => {
    rejects(cf.customFieldFiltersSchema, { 'Bad-Key': { is: true } });
    rejects(cf.customFieldFiltersSchema, { 'custom:x': { is: true } });
    // An object literal would set the prototype; JSON.parse makes an own key.
    rejects(cf.customFieldFiltersSchema, JSON.parse('{"__proto__":{"is":true}}'));
  });

  it('accepts `constructor` as an ordinary key (refusing it is the port\'s job)', () => {
    accepts(cf.customFieldFiltersSchema, JSON.parse('{"constructor":{"is":true}}'));
  });

  it('accepts 10 keys and rejects 11', () => {
    expect(cf.CUSTOM_FIELD_FILTERS_MAX_KEYS).toBe(10);
    const ten = Object.fromEntries(values('k', 10).map((k) => [k, { is: true }]));
    const eleven = Object.fromEntries(values('k', 11).map((k) => [k, { is: true }]));
    accepts(cf.customFieldFiltersSchema, ten);
    rejects(cf.customFieldFiltersSchema, eleven);
  });

  it('accepts 100 `in` values summed over keys and rejects 101', () => {
    expect(cf.CUSTOM_FIELD_FILTERS_MAX_IN_VALUES).toBe(100);
    accepts(cf.customFieldFiltersSchema, { a: { in: values('a', 50) }, b: { in: values('b', 50) } });
    rejects(cf.customFieldFiltersSchema, {
      a: { in: values('a', 50) },
      b: { in: values('b', 50) },
      c: { in: ['c'] },
    });
  });
});

describe('§1.2 customFieldFiltersQueryParamSchema', () => {
  const schema = cf.customFieldFiltersQueryParamSchema;

  it('maps an absent or empty parameter to undefined', () => {
    expect(schema.parse(undefined)).toBeUndefined();
    expect(schema.parse('')).toBeUndefined();
  });

  it('parses the JSON record', () => {
    expect(schema.parse('{"src":{"in":["a","b"]}}')).toEqual({ src: { in: ['a', 'b'] } });
  });

  it('refuses an array (a repeated parameter)', () => {
    rejects(schema, ['{"src":{"is":true}}', '{"src":{"is":false}}']);
  });

  it('refuses a parameter that is not JSON', () => {
    const result = schema.safeParse('{x');
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toContain('customFieldFilters is not JSON');
  });

  it('locates a bad bound relative to the parameter', () => {
    const result = schema.safeParse(JSON.stringify({ src: { from: '2026-02-30' } }));
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([['src', 'from']]);
  });

  it('refuses a raw string over 8000 characters', () => {
    const raw = JSON.stringify({ src: { contains: 'x'.repeat(8000) } });
    expect(raw.length).toBeGreaterThan(8000);
    rejects(schema, raw);
  });

  it('is idempotent: an already-parsed value parses to itself', () => {
    const raw = JSON.stringify({ src: { in: ['a'] }, amount: { min: '-12.5', max: '3' } });
    const once = schema.parse(raw);
    expect(schema.parse(once)).toEqual(once);
    expect(schema.parse(schema.parse(undefined))).toBeUndefined();
  });

  it('validates an already-parsed object and refuses an invalid one', () => {
    expect(schema.parse({ src: { contains: ' a ' } })).toEqual({ src: { contains: 'a' } });
    rejects(schema, { src: { like: 'x' } });
    rejects(schema, { 'Bad-Key': { is: true } });
  });
});

describe('§1.1 the listFilter attribute', () => {
  const definition = {
    id: UUID,
    entityType: 'order',
    key: 'source',
    label: { en: 'Source' },
    labelDefault: 'Source',
    valueType: 'select',
    required: false,
    audience: 'internal',
    sortOrder: 0,
    config: {},
    carryTo: [],
    customerInput: [],
    adminAccess: 'edit',
    options: [],
    createdAt: NOW,
    updatedAt: NOW,
  };

  it('a definition requires listFilter as a boolean', () => {
    rejects(cf.customFieldDefinitionSchema, definition);
    rejects(cf.customFieldDefinitionSchema, { ...definition, listFilter: 'yes' });
    expect(cf.customFieldDefinitionSchema.parse({ ...definition, listFilter: true }).listFilter).toBe(true);
  });

  it('a create without listFilter leaves it undefined', () => {
    const parsed = cf.createCustomFieldDefinitionSchema.parse({
      entityType: 'order',
      key: 'source',
      label: {},
      labelDefault: 'Source',
      valueType: 'text',
      required: false,
      sortOrder: 0,
    });
    expect(parsed.listFilter).toBeUndefined();
    expect(
      cf.createCustomFieldDefinitionSchema.parse({
        entityType: 'order',
        key: 'source',
        label: {},
        labelDefault: 'Source',
        valueType: 'text',
        required: false,
        sortOrder: 0,
        listFilter: true,
      }).listFilter,
    ).toBe(true);
  });

  it('a patch naming only a label carries neither listFilter nor config', () => {
    const parsed = cf.updateCustomFieldDefinitionSchema.parse({ labelDefault: 'x' });
    expect('listFilter' in parsed).toBe(false);
    expect('config' in parsed).toBe(false);
    expect(cf.updateCustomFieldDefinitionSchema.parse({ listFilter: false }).listFilter).toBe(false);
  });

  it('an entity type entry requires listFilter', () => {
    rejects(cf.customFieldEntityTypeInfoSchema, { entityType: 'order', labelKey: 'x' });
    accepts(cf.customFieldEntityTypeInfoSchema, { entityType: 'order', labelKey: 'x', listFilter: true });
  });

  it('the definition error codes include list_filter_unsupported', () => {
    expect(cf.CUSTOM_FIELD_DEFINITION_ERROR_CODES).toContain('list_filter_unsupported');
  });
});

describe('§1.3 customFieldListFilterFieldSchema', () => {
  const field = {
    key: 'source',
    valueType: 'select',
    label: { en: 'Source', pl: 'Źródło' },
    labelDefault: 'Source',
    options: [{ value: 'web', label: { en: 'Web' }, labelDefault: 'Web' }],
  };

  it('accepts the offered field', () => {
    accepts(cf.customFieldListFilterFieldSchema, field);
    accepts(cf.customFieldListFilterFieldsResponseSchema, { data: [field] });
  });

  it('carries no audience, required, config or listFilter (strict)', () => {
    for (const extra of [
      { audience: 'internal' },
      { required: true },
      { config: {} },
      { listFilter: true },
      { id: UUID },
      { sortOrder: 0 },
    ]) {
      rejects(cf.customFieldListFilterFieldSchema, { ...field, ...extra });
    }
    const shape = cf.customFieldListFilterFieldSchema.shape as Record<string, unknown>;
    for (const member of ['audience', 'required', 'config', 'listFilter']) {
      expect(Object.hasOwn(shape, member)).toBe(false);
    }
  });
});

describe('§1.4 isCustomFieldFilterUnavailableFailure', () => {
  it('narrows an Error named CustomFieldFilterUnavailableError with a keys array', () => {
    const failure = Object.assign(new Error('unavailable'), {
      name: 'CustomFieldFilterUnavailableError',
      keys: ['source'],
    });
    expect(cf.isCustomFieldFilterUnavailableFailure(failure)).toBe(true);
  });

  it('rejects a plain Error, null and a bare keys object', () => {
    expect(cf.isCustomFieldFilterUnavailableFailure(new Error('x'))).toBe(false);
    expect(cf.isCustomFieldFilterUnavailableFailure(null)).toBe(false);
    expect(cf.isCustomFieldFilterUnavailableFailure({ keys: [] })).toBe(false);
  });
});

describe('§1.4 operators per value type', () => {
  const types: Record<string, cf.CustomFieldValueType> = { flag: 'boolean', note: 'text', due: 'date' };
  const typeOf = (key: string) => types[key];

  it('accepts the operators of each type', () => {
    expect(() =>
      cf.assertCustomFieldFilterOperators(
        { flag: { is: true }, note: { contains: 'x' }, due: { from: '2026-01-01', to: '2026-02-01' } },
        typeOf,
      ),
    ).not.toThrow();
  });

  it('refuses every operator that does not apply, located at the key and the operator', () => {
    let caught: unknown;
    try {
      cf.assertCustomFieldFilterOperators({ flag: { contains: 'x' }, note: { min: '1' }, unknown: { is: true } }, typeOf);
    } catch (error) {
      caught = error;
    }
    expect((caught as { name?: string }).name).toBe('ZodError');
    expect((caught as { issues: Array<{ path: unknown[] }> }).issues.map((issue) => issue.path)).toEqual([
      ['flag', 'contains'],
      ['note', 'min'],
    ]);
  });
});

describe('feature 172 — the page_builder value type takes no filter', () => {
  it('has an operator row, and the row is empty', () => {
    expect(Object.keys(cf.CUSTOM_FIELD_FILTER_OPERATORS).sort()).toEqual(
      [...cf.customFieldValueTypeSchema.options].sort(),
    );
    expect(cf.CUSTOM_FIELD_FILTER_OPERATORS.page_builder).toEqual([]);
  });

  it('refuses every operator on a page_builder field', () => {
    let caught: unknown;
    try {
      cf.assertCustomFieldFilterOperators(
        { guide: { contains: 'x', is: true } },
        (key) => (key === 'guide' ? 'page_builder' : undefined),
      );
    } catch (error) {
      caught = error;
    }
    expect((caught as { issues: Array<{ path: unknown[] }> }).issues.map((issue) => issue.path)).toEqual([
      ['guide', 'contains'],
      ['guide', 'is'],
    ]);
  });
});

describe('§1.4 customFieldFilterUnavailable', () => {
  it('builds a failure the guard narrows, naming the keys', () => {
    const failure = cf.customFieldFilterUnavailable(['a', 'b']);
    expect(cf.isCustomFieldFilterUnavailableFailure(failure)).toBe(true);
    expect(failure.keys).toEqual(['a', 'b']);
  });
});

describe('§1.4 ranges', () => {
  it('refuses a minimum above the maximum and a start after the end, at the key', () => {
    let caught: unknown;
    try {
      cf.assertCustomFieldFilterRanges({
        amount: { min: '10', max: '9.5' },
        due: { from: '2026-03-01', to: '2026-02-01' },
        ok: { min: '-1', max: '1' },
        same: { from: '2026-01-01', to: '2026-01-01' },
      });
    } catch (error) {
      caught = error;
    }
    expect((caught as { name?: string }).name).toBe('ZodError');
    expect((caught as { issues: Array<{ path: unknown[] }> }).issues.map((issue) => issue.path)).toEqual([
      ['amount', 'min'],
      ['due', 'from'],
    ]);
  });

  it('accepts open and ordered ranges', () => {
    expect(() => cf.assertCustomFieldFilterRanges({ a: { min: '1' }, b: { to: '2026-01-01' } })).not.toThrow();
  });
});

describe('updateCustomFieldOptionSchema', () => {
  it('carries only what a patch names — no defaults that would reset the rest', () => {
    expect(cf.updateCustomFieldOptionSchema.parse({ labelDefault: 'x' })).toEqual({ labelDefault: 'x' });
    expect(cf.updateCustomFieldOptionSchema.parse({ sortOrder: 2 })).toEqual({ sortOrder: 2 });
  });

  it('never takes the stored value', () => {
    expect(cf.updateCustomFieldOptionSchema.parse({ value: 'renamed', isDefault: true })).toEqual({ isDefault: true });
  });
});

/**
 * `specs/178-extensible-columns/` FR-010, research R-8 — the one custom-field
 * host binding registry. `custom_fields`' storage binding reads it and the
 * platform derives its extensible host list from it, so there is no second list.
 */
describe('CUSTOM_FIELD_HOST_BINDINGS', () => {
  it('binds every supported entity type, and nothing else', () => {
    expect(Object.keys(cf.CUSTOM_FIELD_HOST_BINDINGS).sort()).toEqual(
      [...cf.supportedEntityTypeSchema.options].sort(),
    );
    // Issue #2005 — the notes of an Opportunity and of a Project are the tenth
    // and eleventh hosts.
    expect(Object.keys(cf.CUSTOM_FIELD_HOST_BINDINGS)).toHaveLength(11);
  });

  it('carries the table, the value column and the owning module of each host', () => {
    for (const binding of Object.values(cf.CUSTOM_FIELD_HOST_BINDINGS)) {
      expect(binding.table).toMatch(/^[a-z][a-z_]*$/);
      expect(binding.valueColumn).toMatch(/^[a-z][a-z_]*$/);
      expect(binding.ownerModuleId).toMatch(/^[a-z][a-z_]*$/);
    }
  });

  it('binds products to the products table, whose value bag is a column', () => {
    expect(cf.CUSTOM_FIELD_HOST_BINDINGS.product).toEqual({
      table: 'products',
      valueColumn: 'attribute_values',
      ownerModuleId: 'catalog',
      entityClassName: 'Product',
      aggregatePort: 'catalogProductCommandPort',
    });
  });

  /**
   * `specs/187-side-table-extensions/contracts/entity-extension-declaration.md`
   * §2 (FR-003) — the class name of the entity mapping each host table, so a
   * side-table declaration names its host as `<ownerModuleId>.<EntityClassName>`.
   * Metadata rule M0 holds these to the discovered entities at every ORM
   * initialisation.
   */
  it('names the entity class that maps each host table (187 T006)', () => {
    expect(
      Object.fromEntries(Object.entries(cf.CUSTOM_FIELD_HOST_BINDINGS).map(([type, b]) => [type, b.entityClassName])),
    ).toEqual({
      organization: 'Organization',
      customer: 'CustomerAccount',
      order: 'Order',
      quote_request: 'QuoteRequest',
      product: 'Product',
      category: 'Category',
      opportunity: 'CrmOpportunity',
      project: 'Project',
      task: 'Task',
      opportunity_note: 'CrmOpportunityComment',
      project_note: 'ProjectComment',
    });
  });

  it('names the module that maps each table', () => {
    const owners = Object.fromEntries(
      Object.values(cf.CUSTOM_FIELD_HOST_BINDINGS).map((b) => [b.table, b.ownerModuleId]),
    );
    expect(owners).toEqual({
      categories: 'catalog',
      orders: 'orders',
      organizations: 'organizations',
      customer_accounts: 'customer_accounts',
      quote_requests: 'quote_requests',
      products: 'catalog',
      crm_opportunities: 'crm',
      projects: 'projects',
      tasks: 'tasks',
      crm_opportunity_comments: 'crm',
      project_comments: 'projects',
    });
  });

  /**
   * Issue #2005 — a note's values are written with the note, through the
   * comment write of its parent's aggregate port (`addComment`).
   */
  it('binds the notes of an Opportunity and of a Project to their comment tables', () => {
    expect(cf.CUSTOM_FIELD_HOST_BINDINGS.opportunity_note).toEqual({
      table: 'crm_opportunity_comments',
      valueColumn: 'custom_field_values',
      ownerModuleId: 'crm',
      entityClassName: 'CrmOpportunityComment',
      aggregatePort: 'opportunityCommandPort',
    });
    expect(cf.CUSTOM_FIELD_HOST_BINDINGS.project_note).toEqual({
      table: 'project_comments',
      valueColumn: 'custom_field_values',
      ownerModuleId: 'projects',
      entityClassName: 'ProjectComment',
      aggregatePort: 'projectCommandPort',
    });
  });

  /**
   * `specs/186-aggregate-ports/` research R-14 (D-293, OD-3) — each host names
   * the one write port of its aggregate, the port a server-side custom-field
   * write goes through. Port names are not derivable from the entity type
   * (`category` → `catalogCategoryCommandPort`), so the row says it.
   */
  it('names each host aggregate port, a `<aggregate>CommandPort` container name', () => {
    for (const [entityType, binding] of Object.entries(cf.CUSTOM_FIELD_HOST_BINDINGS)) {
      expect(binding.aggregatePort, entityType).toMatch(/^[a-z][A-Za-z]*CommandPort$/);
    }
  });

  it('binds each host to the aggregate port data-model.md names', () => {
    expect(
      Object.fromEntries(Object.entries(cf.CUSTOM_FIELD_HOST_BINDINGS).map(([type, b]) => [type, b.aggregatePort])),
    ).toEqual({
      organization: 'organizationCommandPort',
      customer: 'customerAccountCommandPort',
      order: 'orderCommandPort',
      quote_request: 'quoteRequestCommandPort',
      product: 'catalogProductCommandPort',
      category: 'catalogCategoryCommandPort',
      opportunity: 'opportunityCommandPort',
      project: 'projectCommandPort',
      task: 'taskCommandPort',
      // Issue #2005 — a note is a child of its parent's aggregate and is
      // written through that aggregate's port (`addComment`).
      opportunity_note: 'opportunityCommandPort',
      project_note: 'projectCommandPort',
    });
  });

  it('gives no two hosts of different aggregates one port', () => {
    // A note host shares its parent's port: the same aggregate, not another one.
    const CHILD_OF: Record<string, string> = { opportunity_note: 'opportunity', project_note: 'project' };
    const aggregates = Object.keys(cf.CUSTOM_FIELD_HOST_BINDINGS).filter((type) => !(type in CHILD_OF));
    const ports = aggregates.map((type) => cf.CUSTOM_FIELD_HOST_BINDINGS[type as cf.SupportedEntityType].aggregatePort);
    expect(new Set(ports).size).toBe(ports.length);
    for (const [child, parent] of Object.entries(CHILD_OF)) {
      expect(cf.CUSTOM_FIELD_HOST_BINDINGS[child as cf.SupportedEntityType].aggregatePort).toBe(
        cf.CUSTOM_FIELD_HOST_BINDINGS[parent as cf.SupportedEntityType].aggregatePort,
      );
    }
  });
});

/**
 * `specs/223-project-value-and-parties/` research R-9, FR-044 and FR-046 — the
 * one rule that decides whether a value is a web address, and the `webAddress`
 * mark on the definition, create and update shapes.
 */
describe('webAddressHref', () => {
  it.each([
    ['http://example.com', 'plain http'],
    ['https://example.com/records/42?tab=a#b', 'path, query and fragment'],
    ['HTTPS://EXAMPLE.COM', 'scheme in capitals'],
    ['https://example.com:8443/x', 'a port'],
    ['https://bücher.example/katalog', 'a host outside ASCII'],
    [`https://example.com/${'a'.repeat(cf.WEB_ADDRESS_MAX - 'https://example.com/'.length)}`, 'exactly the maximum'],
  ])('accepts %s (%s)', (value) => {
    expect(cf.webAddressHref(value)).toBe(value);
  });

  it.each([
    ['javascript:alert(1)', 'javascript scheme'],
    ['data:text/html,<b>x</b>', 'data scheme'],
    ['ftp://example.com', 'another scheme'],
    ['/records/42', 'a relative address'],
    ['//example.com/x', 'a scheme-relative address'],
    ['example.com', 'no scheme'],
    ['https://user@example.com', 'a user name'],
    ['https://user:secret@example.com', 'a user name and password'],
    ['https://example.com\\@evil.test', 'a backslash'],
    ['https://example.com/a b', 'a space'],
    [' https://example.com', 'leading whitespace'],
    ['https://example.com/\n', 'a line feed'],
    [`https://example.com/${'a'.repeat(cf.WEB_ADDRESS_MAX - 'https://example.com/'.length + 1)}`, 'one over the maximum'],
    ['https://example.com/\u202Egnp.exe', 'a bidirectional override'],
    ['https://exa\u200Bmple.com', 'a zero-width space'],
    ['https://example.com/\u0007', 'a control character'],
    ['https://example.com/\u2028', 'a line separator'],
    ['https://example.com/\uFE0F', 'a variation selector in the path'],
    ['https://exa\u034Fmple.com', 'a combining grapheme joiner in the host'],
    ['https://example.com/\u3164', 'a Hangul filler'],
    ['https://example.com/?q=\u{E0080}', 'a tag-range ignorable in the query'],
    ['https://', 'no host'],
    ['https://[::1', 'an unparseable host'],
    ['', 'empty'],
  ])('refuses %j (%s)', (value) => {
    expect(cf.webAddressHref(value)).toBeNull();
  });

  it.each([[42], [null], [undefined], [['https://example.com']], [{ href: 'https://example.com' }]])(
    'refuses a value that is not a string: %j',
    (value) => {
      expect(cf.webAddressHref(value)).toBeNull();
    },
  );
});

describe('the webAddress mark', () => {
  const create = {
    entityType: 'project',
    key: 'crm_link',
    label: {},
    labelDefault: 'CRM link',
    valueType: 'text',
    required: false,
    sortOrder: 0,
  };

  it('is false on an answer that predates it and kept when given', () => {
    const definition = {
      id: UUID,
      ...create,
      audience: 'internal',
      config: {},
      listFilter: false,
      carryTo: [],
      customerInput: [],
      adminAccess: 'edit',
      options: [],
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(cf.customFieldDefinitionSchema.parse(definition).webAddress).toBe(false);
    expect(cf.customFieldDefinitionSchema.parse({ ...definition, webAddress: true }).webAddress).toBe(true);
    rejects(cf.customFieldDefinitionSchema, { ...definition, webAddress: 'yes' });
  });

  it('a create takes it as optional', () => {
    expect(cf.createCustomFieldDefinitionSchema.parse(create).webAddress).toBeUndefined();
    expect(cf.createCustomFieldDefinitionSchema.parse({ ...create, webAddress: true }).webAddress).toBe(true);
  });

  it('an update without the key leaves it absent', () => {
    expect('webAddress' in cf.updateCustomFieldDefinitionSchema.parse({ labelDefault: 'x' })).toBe(false);
    expect(cf.updateCustomFieldDefinitionSchema.parse({ webAddress: false }).webAddress).toBe(false);
  });
});
