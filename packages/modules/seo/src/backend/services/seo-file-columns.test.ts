import { describe, expect, it, vi } from 'vitest';
import { SEO_PRODUCT_FILE_COLUMNS, type SeoEntityType } from '@endora-commerce/contracts';

import {
  SEO_COLUMN_BINDINGS,
  checkSeoCells,
  seoColumnBinding,
  type SeoCellCheckInput,
  type SeoColumnBinding,
  type SeoPageExistenceLookup,
  type SeoPageRef,
} from './seo-file-columns.js';
import { createSeoProductMetaWritePort } from './product-meta-write.js';

/**
 * Spec 216 (FR-061, FR-062; `specs/216-seo-metadata-import-export/contracts/ports.md` §11.2) — the
 * per-cell check of the SEO import files: one binding per column (its check and its reader), one
 * runner that looks stored data up once per page type per batch and then judges each cell alone.
 */

const PRODUCT = '00000000-0000-4000-8000-000000000001';
const CHANNEL = '00000000-0000-4000-8000-0000000000c1';
const productPage: SeoPageRef = { entityType: 'product', entityId: PRODUCT };

const cell = (
  field: string,
  op: SeoCellCheckInput['op'],
  scope: SeoCellCheckInput['scope'] = { kind: 'product', ref: { level: 'channel', channelId: CHANNEL } },
  page: SeoPageRef = productPage,
): SeoCellCheckInput => ({ field, page, scope, op });
const GLOBAL: SeoCellCheckInput['scope'] = { kind: 'product', ref: { level: 'global' } };
const noLookup: SeoPageExistenceLookup = async () => {
  throw new Error('no cell needs stored data');
};

describe('checkSeoCells — the runner (spec 216, ports.md §11.2)', () => {
  it('answers in input order, one outcome per cell; a refused cell carries its code, the others stay ok', async () => {
    const answers = await checkSeoCells(
      SEO_COLUMN_BINDINGS,
      [cell('title', { op: 'set', value: 'Fine' }), cell('title', { op: 'set', value: 'x'.repeat(161) }), cell('description', { op: 'empty' })],
      noLookup,
    );
    expect(answers).toEqual([
      { ok: true, op: { op: 'set', value: 'Fine' } },
      { ok: false, code: 'too_long' },
      { ok: true, op: { op: 'empty' } },
    ]);
  });

  it('looks stored data up once per page type for a whole batch, never per cell', async () => {
    // A test-only column whose check needs the page a cell names (spec 220's canonical target is one).
    const target = (c: SeoCellCheckInput): SeoPageRef => {
      const [entityType, entityId] = String(c.op.op === 'set' ? c.op.value : '').split(':') as [SeoEntityType, string];
      return { entityType, entityId };
    };
    const probe: SeoColumnBinding = seoColumnBinding('testTarget', {
      needs: (c) => [target(c)],
      check: (c, facts) => (facts.pageExists(target(c)) ? { ok: true, op: c.op } : { ok: false, code: 'target_missing' }),
    });
    const bindings = new Map([...SEO_COLUMN_BINDINGS, ['testTarget', probe]]);
    const types: SeoEntityType[] = ['product', 'category', 'cms_page'];
    const cells = Array.from({ length: 3000 }, (_, i) =>
      cell('testTarget', { op: 'set', value: `${types[i % 3]}:${String(i % 7).padStart(12, '0')}` }),
    );
    const lookup = vi.fn<SeoPageExistenceLookup>(async (_type, ids) => new Set(ids.filter((id) => !id.endsWith('6'))));

    const answers = await checkSeoCells(bindings, cells, lookup);

    expect(lookup).toHaveBeenCalledTimes(3);
    expect(lookup.mock.calls.map(([type]) => type).sort()).toEqual(['category', 'cms_page', 'product']);
    for (const [, ids] of lookup.mock.calls) expect(new Set(ids).size).toBe(ids.length);
    expect(answers).toHaveLength(3000);
    expect(answers[6]).toEqual({ ok: false, code: 'target_missing' });
    expect(answers[0]).toEqual({ ok: true, op: cells[0]!.op });
  });

  it('looks nothing up when no cell needs anything', async () => {
    const lookup = vi.fn<SeoPageExistenceLookup>(async () => new Set<string>());
    await checkSeoCells(SEO_COLUMN_BINDINGS, [cell('title', { op: 'set', value: 'a' }), cell('ogImageUrl', { op: 'inherit' })], lookup);
    await checkSeoCells(SEO_COLUMN_BINDINGS, [], lookup);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('asking about a page no cell of the batch declared is a bug, and throws', async () => {
    const sneaky = seoColumnBinding('sneaky', {
      check: (c, facts) => (facts.pageExists({ entityType: 'category', entityId: 'undeclared' }) ? { ok: true, op: c.op } : { ok: false, code: 'x' }),
    });
    await expect(checkSeoCells(new Map([['sneaky', sneaky]]), [cell('sneaky', { op: 'empty' })], noLookup)).rejects.toThrow(/undeclared/);
  });

  it('a field with no binding answers not_supported', async () => {
    expect(await checkSeoCells(SEO_COLUMN_BINDINGS, [cell('keywords', { op: 'set', value: 'x' })], noLookup)).toEqual([
      { ok: false, code: 'not_supported' },
    ]);
  });
});

describe("216's five bindings (the write port's own rules)", () => {
  it.each([
    ['title', 160],
    ['description', 400],
    ['ogTitle', 160],
    ['ogDescription', 400],
    ['ogImageUrl', 2048],
  ])('%s: up to %i characters accepted, one more too_long', async (field, max) => {
    const value = (n: number) => (field === 'ogImageUrl' ? `https://x.example/${'a'.repeat(n - 'https://x.example/'.length)}` : 'a'.repeat(n));
    expect(await checkSeoCells(SEO_COLUMN_BINDINGS, [cell(field, { op: 'set', value: value(max) }), cell(field, { op: 'set', value: value(max + 1) })], noLookup)).toEqual([
      { ok: true, op: { op: 'set', value: value(max) } },
      { ok: false, code: 'too_long' },
    ]);
  });

  it.each(['javascript:alert(1)', '//evil.example/x', '/\\evil', 'https://user:pw@host/x'])('an unsafe image URL %s is unsafe_url', async (value) => {
    expect(await checkSeoCells(SEO_COLUMN_BINDINGS, [cell('ogImageUrl', { op: 'set', value })], noLookup)).toEqual([{ ok: false, code: 'unsafe_url' }]);
  });

  it('a site-relative image path is accepted', async () => {
    expect(await checkSeoCells(SEO_COLUMN_BINDINGS, [cell('ogImageUrl', { op: 'set', value: '/media/x.jpg' })], noLookup)).toEqual([
      { ok: true, op: { op: 'set', value: '/media/x.jpg' } },
    ]);
  });

  it('INHERIT at a product’s Global is inherit_at_global; at Channel it is accepted; empty is accepted anywhere', async () => {
    expect(
      await checkSeoCells(
        SEO_COLUMN_BINDINGS,
        [cell('title', { op: 'inherit' }, GLOBAL), cell('title', { op: 'inherit' }), cell('title', { op: 'empty' }, GLOBAL), cell('ogImageUrl', { op: 'empty' })],
        noLookup,
      ),
    ).toEqual([
      { ok: false, code: 'inherit_at_global' },
      { ok: true, op: { op: 'inherit' } },
      { ok: true, op: { op: 'empty' } },
      { ok: true, op: { op: 'empty' } },
    ]);
  });

  it('INHERIT at a language scope (the sheet) is accepted', async () => {
    const language: SeoCellCheckInput['scope'] = { kind: 'language', language: 'pl-PL' };
    const page: SeoPageRef = { entityType: 'category', entityId: PRODUCT };
    expect(await checkSeoCells(SEO_COLUMN_BINDINGS, [cell('description', { op: 'inherit' }, language, page)], noLookup)).toEqual([
      { ok: true, op: { op: 'inherit' } },
    ]);
  });

  it('every row of SEO_PRODUCT_FILE_COLUMNS has a binding of the same field', () => {
    for (const row of SEO_PRODUCT_FILE_COLUMNS) expect(SEO_COLUMN_BINDINGS.get(row.field)?.field, row.column).toBe(row.field);
  });

  it('a binding reads the stored value as stored by default: state[field], null when absent', () => {
    const state = { entityType: 'product', entityId: PRODUCT, channelId: null, locale: null, title: 'Stored', ogImageUrl: null };
    expect(SEO_COLUMN_BINDINGS.get('title')!.read(state)).toBe('Stored');
    expect(SEO_COLUMN_BINDINGS.get('ogImageUrl')!.read(state)).toBeNull();
    expect(SEO_COLUMN_BINDINGS.get('description')!.read(state)).toBeNull();
    const later = seoColumnBinding('robots', { check: (c) => ({ ok: true, op: c.op }) });
    expect(later.read({ ...state, robots: 'NOINDEX, FOLLOW' })).toBe('NOINDEX, FOLLOW');
  });
});

describe('seoProductMetaWritePort.checkCells (ports.md §11.3)', () => {
  it('maps its cells onto the runner with the product as the page, and answers in order', async () => {
    const seen: SeoCellCheckInput[] = [];
    const spy = seoColumnBinding('testProbe', {
      needs: (c) => [c.page],
      check: (c, facts) => {
        seen.push(c);
        return facts.pageExists(c.page) ? { ok: true, op: c.op } : { ok: false, code: 'target_missing' };
      },
    });
    const lookup = vi.fn<SeoPageExistenceLookup>(async (_type, ids) => new Set(ids));
    const port = createSeoProductMetaWritePort({ bindings: new Map([...SEO_COLUMN_BINDINGS, ['testProbe', spy]]), lookup });

    const answers = await port.checkCells({
      cells: [
        { productId: PRODUCT, scope: { level: 'global' }, field: 'title', op: { op: 'inherit' } },
        { productId: PRODUCT, scope: { level: 'channel', channelId: CHANNEL }, field: 'testProbe', op: { op: 'set', value: 'v' } },
        { productId: PRODUCT, scope: { level: 'global' }, field: 'keywords', op: { op: 'empty' } },
      ],
    });

    expect(answers).toEqual([{ ok: false, code: 'inherit_at_global' }, { ok: true, op: { op: 'set', value: 'v' } }, { ok: false, code: 'not_supported' }]);
    expect(seen).toEqual([
      { field: 'testProbe', page: productPage, scope: { kind: 'product', ref: { level: 'channel', channelId: CHANNEL } }, op: { op: 'set', value: 'v' } },
    ]);
    expect(lookup).toHaveBeenCalledExactlyOnceWith('product', [PRODUCT]);
  });

  it('takes no EntityManager: it cannot write or flush, and with the shipped bindings it looks nothing up', async () => {
    const lookup = vi.fn<SeoPageExistenceLookup>(async () => new Set<string>());
    const port = createSeoProductMetaWritePort({ lookup });
    expect(port.checkCells.length).toBe(1);
    expect(await port.checkCells({ cells: [{ productId: PRODUCT, scope: { level: 'global' }, field: 'title', op: { op: 'set', value: 'T' } }] })).toEqual([
      { ok: true, op: { op: 'set', value: 'T' } },
    ]);
    expect(lookup).not.toHaveBeenCalled();
  });
});

/** Spec 220, FR-040 (`specs/220-page-robots-canonical/contracts/import-export-columns.md`). */
describe('the robots and canonical bindings (spec 220)', () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
  const set = (field: string, value: string, page?: SeoPageRef) => cell(field, { op: 'set', value }, undefined, page);
  const owners = (exists: (type: SeoEntityType) => boolean = () => true) =>
    vi.fn<SeoPageExistenceLookup>(async (type, ids) => new Set(exists(type) ? ids : []));

  it('reads a robots cell in any letter case as its token, and refuses anything else', async () => {
    const cells = ['noindex, Follow', 'INDEX, FOLLOW', 'noindex', ' NOINDEX, FOLLOW'].map((value) => set('robots', value));
    expect(await checkSeoCells(SEO_COLUMN_BINDINGS, cells, noLookup)).toEqual([
      { ok: true, op: { op: 'set', value: 'NOINDEX, FOLLOW' } },
      { ok: true, op: { op: 'set', value: 'INDEX, FOLLOW' } },
      { ok: false, code: 'invalid_robots' },
      { ok: false, code: 'invalid_robots' },
    ]);
  });

  it.each([
    ['https://shop.example/en/c/drills', 'canonical_malformed'],
    ['//evil.example/x', 'canonical_unsafe_path'],
    ['/en/c/drills?page=2', 'canonical_has_query'],
    ['/api/x', 'canonical_protected_path'],
    [`/${'a'.repeat(2048)}`, 'canonical_too_long'],
    [`product:${PRODUCT.toUpperCase()}`, 'canonical_target_self'],
  ])('refuses the canonical cell %s as %s without asking an owner', async (value, code) => {
    expect(await checkSeoCells(SEO_COLUMN_BINDINGS, [set('canonical', value)], noLookup)).toEqual([{ ok: false, code }]);
  });

  it('refuses only the cells whose page does not exist, and writes an accepted one as it is stored', async () => {
    const lookup = owners((type) => type === 'product');
    const cells = [`product:${uuid(0xab).toUpperCase()}`, `cms_page:${uuid(2)}`, 'self', '/en/c/drills'].map((value) => set('canonical', value));
    expect(await checkSeoCells(SEO_COLUMN_BINDINGS, cells, lookup)).toEqual([
      { ok: true, op: { op: 'set', value: `product:${uuid(0xab)}` } },
      { ok: false, code: 'canonical_target_missing' },
      { ok: true, op: { op: 'set', value: 'self' } },
      { ok: true, op: { op: 'set', value: '/en/c/drills' } },
    ]);
    expect(lookup.mock.calls).toEqual([
      ['product', [uuid(0xab)]],
      ['cms_page', [uuid(2)]],
    ]);
  });

  it('asks about each page once, in reads of at most 1 000', async () => {
    const lookup = owners();
    const cells = Array.from({ length: 1001 }, (_, i) => set('canonical', `category:${uuid(i + 1)}`));
    const answers = await checkSeoCells(SEO_COLUMN_BINDINGS, [...cells, ...cells], lookup);
    expect(answers.every((answer) => answer.ok)).toBe(true);
    expect(lookup.mock.calls.map(([, ids]) => ids.length)).toEqual([1000, 1]);
  });

  it.each(['robots', 'canonical'])('%s is never empty, and inherits anywhere but at Global', async (field) => {
    const language = { kind: 'language', language: 'pl-PL' } as const;
    const cells = [cell(field, { op: 'empty' }), cell(field, { op: 'inherit' }, GLOBAL), cell(field, { op: 'inherit' }), cell(field, { op: 'inherit' }, language)];
    expect(await checkSeoCells(SEO_COLUMN_BINDINGS, cells, noLookup)).toEqual([
      { ok: false, code: 'not_emptyable' },
      { ok: false, code: 'inherit_at_global' },
      { ok: true, op: { op: 'inherit' } },
      { ok: true, op: { op: 'inherit' } },
    ]);
  });
});
