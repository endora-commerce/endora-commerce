import { describe, expect, it } from 'vitest';
import {
  QUOTE_LINE_CATALOG_NEUTRAL_ENTRY,
  quoteLineCatalogKey,
  quoteLineCatalogSchema,
  type AdminLineCheckOperator,
  type CatalogAttributeView,
} from '@endora-commerce/contracts';
import { createLineCatalog, type LineCatalogDeps } from './line-catalog.js';

/**
 * `specs/208-quote-line-editing/` T039/T040 (R-7; `contracts/quote-line-api.md` §3; FR-005, FR-007,
 * FR-009, FR-010, FR-026, FR-027; Q-13, S2) — what the line catalogue answers, over fakes of the
 * ports it reads. The visibility seam is `QuoteLineVisibility.visibleLines`; the product, variant
 * and gallery ports have no policy of their own, so they must never see an id no visible line
 * names.
 */

const OP: AdminLineCheckOperator = { kind: 'admin', adminUserId: '00000000-0000-4000-8000-0000000000a9' };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const P1 = id(1);
const P2 = id(2);
const CFG = id(3);
const RED = id(31);
const BLUE = id(32);
const GONE = id(9);
const ARCHIVED = id(4);
const DELETED = id(5);
const ODD = id(6);

const attribute = (
  key: string,
  over: Omit<Partial<CatalogAttributeView>, 'options'> & {
    options?: Array<{ value: string; label: Record<string, string>; labelDefault: string }>;
  } = {},
): CatalogAttributeView =>
  ({
    id: `attr-${key}`,
    key,
    label: { 'en-US': `${key} (en)`, 'pl-PL': `${key} (pl)` },
    labelDefault: key,
    valueType: 'text',
    displayAsSlider: false,
    options: [],
    ...over,
  }) as unknown as CatalogAttributeView;

const ATTRIBUTES: CatalogAttributeView[] = [
  attribute('color', {
    valueType: 'enum',
    options: [
      { value: 'red', label: { 'en-US': 'Red', 'pl-PL': 'Czerwony' }, labelDefault: 'Red' },
      { value: 'blue', label: { 'en-US': 'Blue' }, labelDefault: 'Blue' },
    ],
  }),
  attribute('finish', {
    valueType: 'multiselect',
    options: [
      { value: 'matt', label: { 'en-US': 'Matt' }, labelDefault: 'Matt' },
      { value: 'gloss', label: { 'en-US': 'Gloss' }, labelDefault: 'Gloss' },
    ],
  }),
  attribute('dimmable', { valueType: 'boolean' }),
  attribute('kind', {
    valueType: 'select',
    options: [
      { value: 'lamp', label: { 'en-US': 'Lamp', 'pl-PL': 'Lampa' }, labelDefault: 'Lamp' },
      { value: 'cable', label: { 'en-US': 'Cable' }, labelDefault: 'Cable' },
    ],
  }),
  attribute('tags', { valueType: 'multiselect', options: [{ value: 'x', label: {}, labelDefault: 'X' }] }),
  attribute('note', { label: {}, labelDefault: 'Note default' }),
  attribute('weight', { valueType: 'number' }),
  attribute('material', {
    valueType: 'select',
    options: [{ value: 'oak', label: { 'en-US': 'Oak', 'pl-PL': 'Dąb' }, labelDefault: 'Oak' }],
  }),
];

const product = (pid: string, over: Record<string, unknown> = {}) => ({
  id: pid,
  sku: `SKU-${pid.slice(-2)}`,
  status: 'active',
  attributeValues: {},
  archivedAt: null,
  deletedAt: null,
  ...over,
});

const PRODUCTS = [
  product(P1, { attributeValues: { color: 'red', finish: ['matt', 'gloss'], dimmable: true, kind: 'lamp', note: 'hello' } }),
  product(P2, { attributeValues: { color: 'blue', kind: 'retired-option' } }),
  product(CFG, { attributeValues: { color: 'red', kind: 'cable', dimmable: false } }),
  product(ARCHIVED, { archivedAt: new Date() }),
  product(DELETED, { deletedAt: new Date() }),
  product(ODD, {
    attributeValues: { weight: 1234.5, material: 'retired', finish: ['matt', 'retired'], dimmable: false, tags: [] },
  }),
];
const VARIANTS = [
  { id: RED, parentProductId: CFG, sku: 'CFG-RED', variantAttributeValues: { color: 'red' } },
  { id: BLUE, parentProductId: CFG, sku: 'CFG-BLUE', variantAttributeValues: { color: 'blue', kind: 'lamp' } },
];

interface Recorder {
  findByIds: string[][];
  listVariantsByProductIds: string[][];
  primaryImageUrls: Array<{ ids: string[]; channelId: string | null }>;
  visibleLines: Array<{ operator: AdminLineCheckOperator; lines: unknown }>;
  listAll: number;
}

function harness(
  options: {
    columns?: string[];
    kind?: string;
    visible?: (line: { productId: string; variantId: string | null }) => boolean;
    visibleLines?: LineCatalogDeps['visibility']['visibleLines'];
    translate?: LineCatalogDeps['translate'];
  } = {},
) {
  const calls: Recorder = { findByIds: [], listVariantsByProductIds: [], primaryImageUrls: [], visibleLines: [], listAll: 0 };
  const deps: LineCatalogDeps = {
    visibility: {
      visibleLines:
        options.visibleLines ??
        (async (operator, lines) => {
          calls.visibleLines.push({ operator, lines });
          return lines.map((line) => (options.visible ? options.visible(line) : true));
        }),
    },
    catalogProducts: {
      findByIds: async (ids) => {
        calls.findByIds.push([...ids]);
        return PRODUCTS.filter((p) => ids.includes(p.id)) as never;
      },
      listVariantsByProductIds: async (ids) => {
        calls.listVariantsByProductIds.push([...ids]);
        return VARIANTS.filter((v) => ids.includes(v.parentProductId)) as never;
      },
    },
    attributes: {
      listAll: async () => {
        calls.listAll += 1;
        return ATTRIBUTES;
      },
    },
    gallery: {
      primaryImageUrls: async (ids, channelId) => {
        calls.primaryImageUrls.push({ ids: [...ids], channelId });
        return new Map(ids.map((pid) => [pid, pid === P2 ? null : `https://cdn.test/${pid}.jpg`]));
      },
    },
    settings: {
      lineAttributeColumns: async () => options.columns ?? ['color', 'finish', 'dimmable', 'gone-attribute', 'note'],
      kindAttribute: async () => options.kind ?? 'kind',
    },
    ...(options.translate ? { translate: options.translate } : {}),
  };
  return { calls, catalog: createLineCatalog(deps) };
}

const read = (
  h: ReturnType<typeof harness>,
  lines: Array<{ productId: string; variantId: string | null }>,
  language = 'en',
  channelId: string | null = null,
) => h.catalog.read(OP, { lines, channelId, language });

const key = quoteLineCatalogKey;

describe('quote_requests — the line catalogue (spec 208 T039/T040)', () => {
  it('answers the contract shape', async () => {
    const h = harness();
    const reply = await read(h, [{ productId: P1, variantId: null }]);
    expect(quoteLineCatalogSchema.parse(reply)).toEqual(reply);
  });

  it('the sku is the variant’s, else the product’s; the variant’s own value wins', async () => {
    const h = harness();
    const reply = await read(h, [
      { productId: P1, variantId: null },
      { productId: CFG, variantId: BLUE },
      { productId: CFG, variantId: RED },
    ]);
    expect(reply.entries[key(P1, null)]!.sku).toBe('SKU-01');
    expect(reply.entries[key(CFG, BLUE)]!.sku).toBe('CFG-BLUE');
    expect(reply.entries[key(CFG, BLUE)]!.values['color']).toBe('Blue');
    expect(reply.entries[key(CFG, BLUE)]!.kindValue).toBe('lamp');
    // The product's value where the variant has none of its own.
    expect(reply.entries[key(CFG, RED)]!.values['color']).toBe('Red');
    expect(reply.entries[key(CFG, RED)]!.kindValue).toBe('cable');
  });

  it('labels in the admin language, the default as fallback; multiselect joined; booleans yes/no', async () => {
    const h = harness();
    const en = await read(h, [{ productId: P1, variantId: null }, { productId: CFG, variantId: RED }], 'en');
    expect(en.columns).toEqual([
      { key: 'color', label: 'color (en)' },
      { key: 'finish', label: 'finish (en)' },
      { key: 'dimmable', label: 'dimmable (en)' },
      { key: 'note', label: 'Note default' },
    ]);
    expect(en.entries[key(P1, null)]!.values).toEqual({ color: 'Red', finish: 'Matt, Gloss', dimmable: 'Yes', note: 'hello' });
    expect(en.entries[key(CFG, RED)]!.values['dimmable']).toBe('No');
    expect(en.kind).toEqual({
      key: 'kind',
      label: 'kind (en)',
      options: [
        { value: 'lamp', label: 'Lamp' },
        { value: 'cable', label: 'Cable' },
      ],
    });
    const pl = await read(h, [{ productId: P1, variantId: null }], 'pl');
    expect(pl.columns[0]).toEqual({ key: 'color', label: 'color (pl)' });
    expect(pl.entries[key(P1, null)]!.values['color']).toBe('Czerwony');
    expect(pl.entries[key(P1, null)]!.values['dimmable']).toBe('Tak');
    expect(pl.kind!.options[0]).toEqual({ value: 'lamp', label: 'Lampa' });
  });

  it('a column without a value reads null', async () => {
    const h = harness();
    const reply = await read(h, [{ productId: P2, variantId: null }]);
    expect(reply.entries[key(P2, null)]!.values).toEqual({ color: 'Blue', finish: null, dimmable: null, note: null });
  });

  it('unknown column keys are dropped and the order is kept', async () => {
    const h = harness({ columns: ['note', 'gone', 'color'] });
    const reply = await read(h, [{ productId: P1, variantId: null }]);
    expect(reply.columns.map((c) => c.key)).toEqual(['note', 'color']);
    expect(Object.keys(reply.entries[key(P1, null)]!.values)).toEqual(['note', 'color']);
  });

  it('a kind attribute that is missing or not single-select → kind null; a deleted option → kindValue null', async () => {
    for (const kind of ['', 'gone', 'tags', 'note']) {
      const reply = await read(harness({ kind }), [{ productId: P1, variantId: null }]);
      expect(reply.kind, kind).toBeNull();
      expect(reply.entries[key(P1, null)]!.kindValue, kind).toBeNull();
    }
    // `enum` (stored) and `select` both read as single-select.
    expect((await read(harness({ kind: 'color' }), [{ productId: P1, variantId: null }])).entries[key(P1, null)]!.kindValue).toBe('red');
    const retired = await read(harness(), [{ productId: P2, variantId: null }]);
    expect(retired.entries[key(P2, null)]!.kindValue).toBeNull();
  });

  it('an unknown, deleted or archived product, or an unknown variant, gets the one neutral entry', async () => {
    const h = harness();
    const reply = await read(h, [
      { productId: GONE, variantId: null },
      { productId: ARCHIVED, variantId: null },
      { productId: DELETED, variantId: null },
      { productId: CFG, variantId: id(99) },
      { productId: P1, variantId: RED },
    ]);
    for (const k of [key(GONE, null), key(ARCHIVED, null), key(DELETED, null), key(CFG, id(99)), key(P1, RED)]) {
      expect(reply.entries[k], k).toEqual(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY);
      expect(JSON.stringify(reply.entries[k])).toBe(JSON.stringify(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY));
    }
    // Only live products are asked for an image.
    expect(h.calls.primaryImageUrls.flatMap((c) => c.ids)).not.toContain(GONE);
    expect(h.calls.primaryImageUrls.flatMap((c) => c.ids)).not.toContain(ARCHIVED);
    expect(h.calls.primaryImageUrls.flatMap((c) => c.ids)).not.toContain(DELETED);
  });

  it('the thumbnail is the product’s primary image, for the channel asked', async () => {
    const h = harness();
    const channel = id(77);
    const reply = await read(h, [{ productId: CFG, variantId: RED }, { productId: P2, variantId: null }], 'en', channel);
    expect(reply.entries[key(CFG, RED)]!.thumbnailUrl).toBe(`https://cdn.test/${CFG}.jpg`);
    expect(reply.entries[key(P2, null)]!.thumbnailUrl).toBeNull();
    expect(h.calls.primaryImageUrls).toEqual([{ ids: [CFG, P2], channelId: channel }]);
  });

  it('one call per port per request, however many lines', async () => {
    const h = harness();
    const lines = Array.from({ length: 50 }, (_, i) =>
      i % 3 === 0 ? { productId: P1, variantId: null } : i % 3 === 1 ? { productId: CFG, variantId: RED } : { productId: CFG, variantId: BLUE },
    );
    await read(h, [...lines, { productId: P2, variantId: null }]);
    expect(h.calls.visibleLines).toHaveLength(1);
    expect(h.calls.findByIds).toHaveLength(1);
    expect(h.calls.listVariantsByProductIds).toHaveLength(1);
    expect(h.calls.primaryImageUrls).toHaveLength(1);
    expect(h.calls.listAll).toBe(1);
    expect(new Set(h.calls.findByIds[0]).size).toBe(h.calls.findByIds[0]!.length);
  });

  describe('visibility (FR-007, FR-009, FR-010; Q-13, S2)', () => {
    it('a line it answers false gets the neutral entry, equal to an unknown id’s', async () => {
      const h = harness({ visible: (line) => line.productId !== P2 });
      const reply = await read(h, [
        { productId: P2, variantId: null },
        { productId: GONE, variantId: null },
        { productId: P1, variantId: null },
      ]);
      expect(JSON.stringify(reply.entries[key(P2, null)])).toBe(JSON.stringify(reply.entries[key(GONE, null)]));
      expect(reply.entries[key(P2, null)]).toEqual(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY);
      expect(reply.entries[key(P1, null)]!.exists).toBe(true);
    });

    it('a hidden variant of a visible product is neutral — no thumbnail, sku or product value; its visible sibling keeps its entry', async () => {
      const h = harness({ visible: (line) => line.variantId !== BLUE });
      const reply = await read(h, [
        { productId: CFG, variantId: BLUE },
        { productId: CFG, variantId: RED },
      ]);
      expect(reply.entries[key(CFG, BLUE)]).toEqual(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY);
      expect(reply.entries[key(CFG, RED)]).toMatchObject({ exists: true, sku: 'CFG-RED', thumbnailUrl: `https://cdn.test/${CFG}.jpg` });
    });

    it('the product, variant and gallery ports never receive an id no visible line names', async () => {
      const h = harness({ visible: (line) => line.productId === CFG && line.variantId === RED });
      await read(h, [
        { productId: P1, variantId: null },
        { productId: P2, variantId: null },
        { productId: CFG, variantId: RED },
        { productId: CFG, variantId: BLUE },
      ]);
      expect(h.calls.findByIds).toEqual([[CFG]]);
      expect(h.calls.listVariantsByProductIds).toEqual([[CFG]]);
      expect(h.calls.primaryImageUrls.map((c) => c.ids)).toEqual([[CFG]]);
    });

    it('every line hidden (`no_category`): no product, variant or gallery call; every entry neutral; columns and kind unchanged', async () => {
      const open = await read(harness(), [{ productId: P1, variantId: null }]);
      const h = harness({ visible: () => false });
      const reply = await read(h, [
        { productId: P1, variantId: null },
        { productId: CFG, variantId: RED },
      ]);
      expect(h.calls.findByIds).toEqual([]);
      expect(h.calls.listVariantsByProductIds).toEqual([]);
      expect(h.calls.primaryImageUrls).toEqual([]);
      expect(Object.values(reply.entries)).toEqual([QUOTE_LINE_CATALOG_NEUTRAL_ENTRY, QUOTE_LINE_CATALOG_NEUTRAL_ENTRY]);
      expect(reply.columns).toEqual(open.columns);
      expect(reply.kind).toEqual(open.kind);
    });

    it('visibleLines is asked once, with the caller’s operator, before any catalogue read', async () => {
      const order: string[] = [];
      const h = harness({
        visibleLines: async (operator, lines) => {
          order.push('visibleLines');
          expect(operator).toBe(OP);
          return lines.map(() => true);
        },
      });
      const deps = h.catalog;
      const reply = await deps.read(OP, { lines: [{ productId: P1, variantId: null }], channelId: null, language: 'en' });
      expect(order).toEqual(['visibleLines']);
      expect(reply.entries[key(P1, null)]!.exists).toBe(true);
    });

    it('visibleLines runs before the product, variant and gallery reads', async () => {
      const order: string[] = [];
      const h = harness({ visible: () => true });
      const catalog = createLineCatalog({
        visibility: {
          visibleLines: async (_operator, lines) => {
            order.push('visibleLines');
            return lines.map(() => true);
          },
        },
        catalogProducts: {
          findByIds: async (ids) => {
            order.push('findByIds');
            return PRODUCTS.filter((p) => ids.includes(p.id)) as never;
          },
          listVariantsByProductIds: async (ids) => {
            order.push('listVariantsByProductIds');
            return VARIANTS.filter((v) => ids.includes(v.parentProductId)) as never;
          },
        },
        attributes: { listAll: async () => ATTRIBUTES },
        gallery: {
          primaryImageUrls: async (ids) => {
            order.push('primaryImageUrls');
            return new Map(ids.map((pid) => [pid, null]));
          },
        },
        settings: { lineAttributeColumns: async () => [], kindAttribute: async () => '' },
      });
      await catalog.read(OP, { lines: [{ productId: CFG, variantId: RED }], channelId: null, language: 'en' });
      expect(order[0]).toBe('visibleLines');
      expect(order.slice(1).sort()).toEqual(['findByIds', 'listVariantsByProductIds', 'primaryImageUrls']);
      expect(h.calls.visibleLines).toEqual([]);
    });

    it('a rejection of visibleLines rejects the read', async () => {
      const failure = new Error('visibility unreadable');
      const h = harness({ visibleLines: async () => Promise.reject(failure) });
      await expect(read(h, [{ productId: P1, variantId: null }])).rejects.toBe(failure);
      expect(h.calls.findByIds).toEqual([]);
    });
  });

  it('no lines: no entry, and no visibility or catalogue read', async () => {
    const h = harness();
    const reply = await read(h, []);
    expect(reply.entries).toEqual({});
    expect(h.calls.visibleLines).toEqual([]);
    expect(h.calls.findByIds).toEqual([]);
  });
});

describe('quote_requests — the line catalogue, edges (spec 208 T039/T040, QA)', () => {
  const upperCase = (value: string) => value.toUpperCase();

  it('ids in upper case answer under the lower-case key, and reach the visibility seam in lower case', async () => {
    const h = harness();
    const upper = { productId: upperCase(CFG.replace(/0/g, 'a')), variantId: upperCase(RED) };
    const lower = { productId: upper.productId.toLowerCase(), variantId: upper.variantId.toLowerCase() };
    const reply = await read(h, [upper]);
    expect(Object.keys(reply.entries)).toEqual([key(lower.productId, lower.variantId)]);
    expect(h.calls.visibleLines[0]!.lines).toEqual([lower]);
    expect(h.calls.findByIds).toEqual([[lower.productId]]);
  });

  it('duplicate lines collapse to one entry and one visibility question; the null variant and a variant are two lines', async () => {
    const h = harness();
    const reply = await read(h, [
      { productId: P1, variantId: null },
      { productId: P1, variantId: null },
      { productId: CFG, variantId: null },
      { productId: CFG, variantId: RED },
      { productId: CFG, variantId: RED },
    ]);
    expect(Object.keys(reply.entries)).toEqual([key(P1, null), key(CFG, null), key(CFG, RED)]);
    expect(h.calls.visibleLines[0]!.lines).toHaveLength(3);
    // A configurable product named without a variant answers the product's own data, never a variant's.
    expect(reply.entries[key(CFG, null)]).toMatchObject({ exists: true, sku: 'SKU-03', kindValue: 'cable' });
    expect(reply.entries[key(CFG, RED)]!.sku).toBe('CFG-RED');
  });

  it('a variant that belongs to another product is neutral, byte-identical to an unknown id', async () => {
    const h = harness();
    const reply = await read(h, [
      { productId: P1, variantId: BLUE },
      { productId: GONE, variantId: null },
    ]);
    expect(JSON.stringify(reply.entries[key(P1, BLUE)])).toBe(JSON.stringify(reply.entries[key(GONE, null)]));
  });

  it('hidden, unknown, deleted, archived and hidden-variant lines are byte-identical in the raw JSON', async () => {
    const h = harness({ visible: (line) => line.productId !== P2 && line.variantId !== BLUE });
    const lines = [
      { productId: P2, variantId: null },
      { productId: CFG, variantId: BLUE },
      { productId: GONE, variantId: null },
      { productId: DELETED, variantId: null },
      { productId: ARCHIVED, variantId: null },
    ];
    const reply = await read(h, lines);
    const raw = lines.map((line) => JSON.stringify(reply.entries[key(line.productId, line.variantId)]));
    expect(new Set(raw).size).toBe(1);
    expect(raw[0]).toBe(JSON.stringify(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY));
  });

  it('fails closed: a visibility answer shorter than the lines leaves the missing lines neutral', async () => {
    const h = harness({ visibleLines: async () => [true] });
    const reply = await read(h, [
      { productId: P1, variantId: null },
      { productId: CFG, variantId: RED },
    ]);
    expect(reply.entries[key(P1, null)]!.exists).toBe(true);
    expect(reply.entries[key(CFG, RED)]).toEqual(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY);
    expect(h.calls.findByIds).toEqual([[P1]]);
  });

  it('exactly 200 and 201 lines: still one call per port', async () => {
    for (const count of [200, 201]) {
      const h = harness();
      const lines = Array.from({ length: count }, (_, i) => ({ productId: id(1000 + i), variantId: null }));
      const reply = await read(h, [{ productId: P1, variantId: null }, ...lines.slice(1)]);
      expect(Object.keys(reply.entries)).toHaveLength(count);
      expect(h.calls.visibleLines).toHaveLength(1);
      expect(h.calls.findByIds).toHaveLength(1);
      expect(h.calls.primaryImageUrls).toHaveLength(1);
    }
  });

  it("booleans use the module bundle's yes/no for the request language and channel, as the quote PDF does (#2582)", async () => {
    const asked: Array<{ key: string; language: string; channel: unknown }> = [];
    const h = harness({
      columns: ['dimmable'],
      translate: async (bundleKey, language, _params, options) => {
        asked.push({ key: bundleKey, language, channel: options?.channel });
        if (bundleKey === 'documentTexts.booleans.yes') return 'Owszem';
        // A key the bundle does not hold answers itself, namespaced: the built-in text is kept.
        return `quote_requests.${bundleKey}`;
      },
    });
    const CHANNEL = id(77);
    const reply = await read(h, [{ productId: P1, variantId: null }, { productId: CFG, variantId: RED }], 'pl', CHANNEL);
    expect(reply.entries[key(P1, null)]!.values['dimmable']).toBe('Owszem');
    expect(reply.entries[key(CFG, RED)]!.values['dimmable']).toBe('Nie');
    // Read once per request, never per cell, in the request's channel.
    expect(asked.map((a) => a.key).sort()).toEqual(['documentTexts.booleans.no', 'documentTexts.booleans.yes']);
    expect(asked.every((a) => a.channel === CHANNEL)).toBe(true);
  });

  it('numbers, booleans, multiselect and a deleted option read as text; nothing is left an object', async () => {
    const h = harness({ columns: ['weight', 'material', 'finish', 'dimmable', 'tags'] });
    const en = await read(h, [{ productId: ODD, variantId: null }], 'en');
    expect(en.entries[key(ODD, null)]!.values).toEqual({
      weight: '1,234.5',
      // A deleted option shows its stored value, never an object or a throw.
      material: 'retired',
      finish: 'Matt, retired',
      dimmable: 'No',
      tags: null,
    });
    const pl = await read(h, [{ productId: ODD, variantId: null }], 'pl');
    expect(pl.entries[key(ODD, null)]!.values['weight']).toBe('1234,5');
    expect(pl.entries[key(ODD, null)]!.values['dimmable']).toBe('Nie');
    for (const value of Object.values(pl.entries[key(ODD, null)]!.values)) expect(typeof value === 'string' || value === null).toBe(true);
  });

  it('an unsupported language falls back to the default label, an option without that locale to English', async () => {
    const h = harness({ columns: ['note', 'color'] });
    const de = await read(h, [{ productId: P1, variantId: null }], 'de');
    expect(de.columns).toEqual([
      { key: 'note', label: 'Note default' },
      { key: 'color', label: 'color (en)' },
    ]);
    expect(de.entries[key(P1, null)]!.values['color']).toBe('Red');
    const pl = await read(h, [{ productId: P2, variantId: null }], 'pl');
    expect(pl.entries[key(P2, null)]!.values['color']).toBe('Blue');
  });

  it('a product with no image: thumbnailUrl null, the rest unchanged', async () => {
    const h = harness();
    const reply = await read(h, [{ productId: P2, variantId: null }]);
    expect(reply.entries[key(P2, null)]).toMatchObject({ exists: true, thumbnailUrl: null, sku: 'SKU-02' });
  });
});
