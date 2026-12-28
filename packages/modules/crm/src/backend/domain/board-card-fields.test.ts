import { describe, expect, it } from 'vitest';
import { OPPORTUNITY_BOARD_DEFAULT_CARD_FIELDS } from '@endora-commerce/contracts';
import {
  boardFieldFilterConditions,
  builtinBoardCardFields,
  customBoardCardField,
  isBoardCardFieldDefinition,
  namesCustomBoardField,
  resolveBoardCardFields,
  salesChannelName,
  storedBoardCardFieldRefs,
} from './board-card-fields.js';

const definition = (key: string, valueType: 'text' | 'select', options: string[] = []) =>
  customBoardCardField({
    definition: {
      id: `id-${key}`,
      entityType: 'opportunity',
      key,
      label: { pl: 'Etykieta' },
      labelDefault: 'Label',
      valueType,
      required: false,
      audience: 'internal',
      sortOrder: 0,
      config: {},
      listFilter: false,
      carryTo: [],
      customerInput: [],
      adminAccess: 'edit',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    },
    options: options.map((value, index) => ({
      id: `option-${value}`,
      definitionId: `id-${key}`,
      value,
      label: {},
      labelDefault: value,
      isDefault: false,
      // Reversed, so the test sees the sort and not the input order.
      sortOrder: options.length - index,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    })),
  });

describe('board card fields (User Story 19)', () => {
  it('offers the Quote Request count only while that module is present', () => {
    const refs = (present: boolean) => builtinBoardCardFields(present).map((field) => field.ref);
    expect(refs(true)).toContain('builtin:linkedQuoteRequests');
    expect(refs(false)).not.toContain('builtin:linkedQuoteRequests');
    expect(refs(false)).toContain('builtin:linkedOrders');
    // Every default field is one that is always offered.
    for (const ref of OPPORTUNITY_BOARD_DEFAULT_CARD_FIELDS) expect(refs(false)).toContain(ref);
  });

  it('renders a custom field with its options in their own order', () => {
    expect(definition('lead_source', 'select', ['b', 'a'])).toEqual({
      ref: 'custom:lead_source',
      source: 'custom',
      key: 'lead_source',
      kind: 'select',
      label: { pl: 'Etykieta' },
      labelDefault: 'Label',
      options: [
        { value: 'a', label: {}, labelDefault: 'a' },
        { value: 'b', label: {}, labelDefault: 'b' },
      ],
    });
  });

  it('reads a stored value forgivingly', () => {
    expect(storedBoardCardFieldRefs(undefined)).toEqual([...OPPORTUNITY_BOARD_DEFAULT_CARD_FIELDS]);
    expect(storedBoardCardFieldRefs({ a: 1 })).toEqual([...OPPORTUNITY_BOARD_DEFAULT_CARD_FIELDS]);
    expect(storedBoardCardFieldRefs([])).toEqual([]);
    expect(storedBoardCardFieldRefs(['builtin:value', 3, null, 'builtin:value', 'custom:x'])).toEqual([
      'builtin:value',
      'custom:x',
    ]);
  });

  it('asks for definitions only when a custom field is named', () => {
    expect(namesCustomBoardField(['builtin:value'])).toBe(false);
    expect(namesCustomBoardField(['builtin:value', 'custom:x'])).toBe(true);
  });

  it('resolves the offered references in stored order, six at most, dropping the rest', () => {
    const offered = [...builtinBoardCardFields(false), definition('lead_source', 'text')];
    expect(
      resolveBoardCardFields(['custom:gone', 'custom:lead_source', 'builtin:nope', 'builtin:value'], offered).map(
        (field) => field.ref,
      ),
    ).toEqual(['custom:lead_source', 'builtin:value']);
    expect(resolveBoardCardFields(offered.map((field) => field.ref), offered)).toHaveLength(6);
  });

  it('states a filter only for a field the card shows, and only with an operator of its kind', () => {
    const card = [definition('competitor', 'text'), ...builtinBoardCardFields(false).filter((f) => f.key === 'value')];
    expect(boardFieldFilterConditions(card, undefined)).toEqual([]);
    expect(boardFieldFilterConditions(card, { 'custom:other': { contains: 'x' } })).toEqual([]);
    expect(boardFieldFilterConditions(card, { 'custom:competitor': { min: '1' } })).toEqual([]);
    expect(boardFieldFilterConditions(card, { 'custom:competitor': { contains: 'x' } })).toHaveLength(1);
    // A lowest and a highest amount are two conditions.
    expect(boardFieldFilterConditions(card, { 'builtin:value': { min: '1', max: '2' } })).toHaveLength(2);
  });

  it('binds a field key and every value of a filter, splicing neither into the statement (N-BFR5)', () => {
    const hostile = `x' or '1'='1`;
    const kinds = ['text', 'number', 'boolean', 'date', 'select', 'multiselect'] as const;
    const card = kinds.map((kind) => ({ ...definition('k', 'text'), ref: `custom:${kind}`, key: hostile, kind }));
    const filter = { contains: hostile, in: [hostile], is: true, min: '1', max: '2', from: '2026-01-01', to: '2026-01-02' };
    const conditions = boardFieldFilterConditions(card, Object.fromEntries(card.map((field) => [field.ref, filter])));
    // text 1, number 2, boolean 1, date 2, select 1, multiselect 1.
    expect(conditions).toHaveLength(8);
    for (const condition of conditions) {
      const fragment = (condition as unknown as { id: { $in: { sql: string; params: unknown[] } } }).id.$in;
      expect(fragment.sql).not.toContain(hostile);
      expect(fragment.params).toContain(hostile);
      // As many placeholders as bound values: nothing rides in the text.
      expect(fragment.sql.split('?').length - 1).toBe(fragment.params.length);
    }
  });

  // `specs/224-crm-stalled-opportunities/` FR-035 — the days of an instant filter are the
  // reporting time zone's; the zone is bound like every other value.
  it('counts the days of updatedAt / closedAt in the time zone it is handed, UTC by default', () => {
    const card = builtinBoardCardFields(false).filter((f) => f.key === 'updatedAt' || f.key === 'closedAt');
    expect(card).toHaveLength(2);
    const filters = { 'builtin:updatedAt': { from: '2026-12-02' }, 'builtin:closedAt': { to: '2026-12-01' } };
    const fragments = (zone?: string) =>
      boardFieldFilterConditions(card, filters, zone).map(
        (condition) => (condition as unknown as { id: { $in: { sql: string; params: unknown[] } } }).id.$in,
      );
    const warsaw = fragments('Europe/Warsaw');
    expect(warsaw).toHaveLength(2);
    for (const fragment of warsaw) {
      expect(fragment.sql).toContain('::timestamp at time zone ?');
      expect(fragment.params).toContain('Europe/Warsaw');
      expect(fragment.sql.split('?').length - 1).toBe(fragment.params.length);
    }
    for (const fragment of fragments()) expect(fragment.params).toContain('UTC');
  });

  it('names a Sales Channel in one language, the reader\'s first (N-BFR1)', () => {
    const channel = { code: 'b2b', defaultLanguage: 'de-DE', name: { 'en-US': 'Wholesale', 'pl-PL': 'Hurt', 'de-DE': 'Großhandel' } };
    expect(salesChannelName(channel, 'pl-PL')).toBe('Hurt');
    // The same base language, when the exact one is not named.
    expect(salesChannelName(channel, 'en')).toBe('Wholesale');
    expect(salesChannelName(channel, 'pl')).toBe('Hurt');
    // Neither: the channel's own default language, then any name, then its code.
    expect(salesChannelName(channel, 'fr')).toBe('Großhandel');
    expect(salesChannelName({ code: 'b2b', name: { 'pl-PL': '', 'cs-CZ': 'Velkoobchod' } }, 'fr')).toBe('Velkoobchod');
    expect(salesChannelName({ code: 'b2b', name: {} }, 'en')).toBe('b2b');
    expect(salesChannelName({ code: 'b2b', name: null }, 'en')).toBe('b2b');
  });
});

describe('feature 172 — a Page Builder definition is never a card field', () => {
  const entry = (valueType: 'text' | 'page_builder') => ({
    definition: {
      id: 'id-guide',
      entityType: 'opportunity' as const,
      key: 'guide',
      label: {},
      labelDefault: 'Guide',
      valueType,
      required: false,
      audience: 'internal' as const,
      sortOrder: 0,
      config: {},
      listFilter: false,
      carryTo: [],
      customerInput: [],
      adminAccess: 'edit' as const,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    },
    options: [],
  });

  it('admits every field value type and refuses page_builder', () => {
    expect(isBoardCardFieldDefinition(entry('text'))).toBe(true);
    expect(isBoardCardFieldDefinition(entry('page_builder'))).toBe(false);
  });
});
