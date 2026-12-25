import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  SEO_PRODUCT_FILE_COLUMNS,
  type ProductImportCell,
  type ProductScopedWriteCell,
  type ScopeRef,
  type ScopedWriteOp,
  type SeoFileColumn,
} from '@endora-commerce/contracts';

import { assertIntegrationCells, planImport, planIntegrationCells, seoWritesOf, type SeoImportAnswers } from './scoped-values-import.js';
import type { ScopedProductState } from './scoped-values-state.js';

/**
 * Feature 174 (C2/C3 security review warn 2) — the connector write takes `ScopedWriteOp`s from
 * untyped callers (a JS or PHP bridge), so the op's shape is checked at runtime: anything but
 * exactly `{ op: 'set', value }`, `{ op: 'empty' }` or `{ op: 'inherit' }` refuses the call,
 * and a bare value (the pre-174 shape) never becomes an inherit that deletes an override.
 */
describe('assertIntegrationCells — the op shape at runtime', () => {
  const cell = (op: unknown): ProductScopedWriteCell =>
    ({ scope: { level: 'global' }, field: 'name', op }) as unknown as ProductScopedWriteCell;

  it.each([
    ['a bare string', 'Drill'],
    ['null', null],
    ['an unknown op', { op: 'delete' }],
    ['set without a value', { op: 'set' }],
    ['set with an extra key', { op: 'set', value: 'x', inherit: true }],
    ['empty with a value', { op: 'empty', value: 'x' }],
    ['inherit with an extra key', { op: 'inherit', extra: 1 }],
    ['the save encoding', { inherit: true }],
    ['an array', ['set', 'x']],
  ])('refuses %s as 422 VALIDATION_FAILED naming the cell', (_label, op) => {
    const call = () => assertIntegrationCells([cell({ op: 'set', value: 'ok' }), cell(op)].map((c, i) => ({ ...c, field: i === 0 ? 'description' : 'name' })));
    expect(call).toThrow(expect.objectContaining({ statusCode: 422, code: ERROR_CODES.VALIDATION_FAILED, details: { field: 'cells', index: 1 } }));
  });

  it.each([
    ['set', { op: 'set', value: 'Drill' }],
    ['set null-free value false', { op: 'set', value: false }],
    ['empty', { op: 'empty' }],
    ['inherit', { op: 'inherit' }],
  ])('accepts %s', (_label, op) => {
    expect(() => assertIntegrationCells([cell(op)])).not.toThrow();
  });
});

/**
 * Spec 216, PR-1 step A (T020; FR-005, FR-006, FR-013, FR-061; `contracts/products-csv-seo.md` §2a)
 * — the SEO branch of the import planner. The planner stays **pure**: it judges no SEO value (the
 * async check step before it, `seoProductMetaWritePort.checkCells`, does) and takes the check's
 * answers as data, by cell index. It recognises exactly the families of `SEO_PRODUCT_FILE_COLUMNS`,
 * keeps `SCOPE_INVALID` its own, and collects the accepted cells per scope, keyed by the table's
 * `field`, with the op the check normalised.
 */
describe('planIntegrationCells / planImport — SEO cells on the import path (spec 216, T020)', () => {
  const PRODUCT = '00000000-0000-4000-8000-000000000001';
  const MEMBER = '00000000-0000-4000-8000-0000000000c1';
  const STRANGER = '00000000-0000-4000-8000-0000000000c2';
  const G: ScopeRef = { level: 'global' };
  const C: ScopeRef = { level: 'channel', channelId: MEMBER };
  const CL: ScopeRef = { level: 'channel_language', channelId: MEMBER, languageCode: 'pl-pl' };
  const state = {
    product: { id: PRODUCT, name: 'Drill', description: 'Stored', status: 'active', visibility: 'public', allowedOrganizationIds: [], attributeValues: {} },
    version: '1',
    categoryIds: [],
    members: [{ id: MEMBER, code: 'web', name: 'Web', languages: ['pl-PL'], defaultLanguage: 'pl-PL' }],
    pendingChannels: [],
    channelRows: [],
    languageRows: [],
    valueOverrides: [],
    galleryItems: [],
    galleryLabels: [],
    galleryOverrides: [],
    roleOverrides: [],
    attachments: [],
    attachmentOverrides: [],
    packagingUnits: [],
    packagingOverrides: [],
    urlKeys: [],
    attributes: new Map(),
  } as unknown as ScopedProductState;
  const seoCell = (field: ProductImportCell['field'], scope: ScopeRef, op: ProductImportCell['op'] = { op: 'set', value: 'Value' }): ProductImportCell => ({
    scope,
    field,
    op,
  });
  const accept = (...ops: Array<ScopedWriteOp<string>>): SeoImportAnswers => new Map(ops.map((op, index) => [index, { ok: true, op }]));

  it('with SEO allowed, accepts seo:<field> at Global, Channel and Channel × language, collected per scope by field', () => {
    const cells = [seoCell('seo:title', G, { op: 'set', value: 'G' }), seoCell('seo:description', C, { op: 'empty' }), seoCell('seo:title', CL, { op: 'inherit' })];
    const planned = planIntegrationCells(state, cells, undefined, 'import', { answers: accept({ op: 'set', value: 'G' }, { op: 'empty' }, { op: 'inherit' }) });
    expect(planned.refused).toEqual([]);
    expect(planned.seoRefused).toEqual([]);
    expect(planned.plans).toEqual([]);
    expect(planned.seo).toEqual([
      { scope: G, changes: { title: { op: 'set', value: 'G' } }, indexes: { title: 0 } },
      { scope: C, changes: { description: { op: 'empty' } }, indexes: { description: 1 } },
      // The language as the channel spells it, as every other import write.
      { scope: { level: 'channel_language', channelId: MEMBER, languageCode: 'pl-PL' }, changes: { title: { op: 'inherit' } }, indexes: { title: 2 } },
    ]);
    expect(planned.accepted).toBe(3);
  });

  it('writes the op the check normalised, not the cell’s', () => {
    const planned = planIntegrationCells(state, [seoCell('seo:title', G, { op: 'set', value: ' raw ' })], undefined, 'import', {
      answers: accept({ op: 'set', value: 'normalised' }),
    });
    expect(planned.seo[0]!.changes).toEqual({ title: { op: 'set', value: 'normalised' } });
  });

  it('without SEO allowed every SEO cell is not_supported; the connector path always (FR-013)', () => {
    const cells = [seoCell('seo:title', G), seoCell('seo:ogImageUrl', C)];
    for (const planned of [
      planIntegrationCells(state, cells, undefined, 'import'),
      planIntegrationCells(state, cells, undefined, 'connector', { answers: accept({ op: 'set', value: 'Value' }, { op: 'set', value: 'Value' }) }),
    ]) {
      expect(planned.refused.map((r) => [r.index, r.code])).toEqual([
        [0, 'not_supported'],
        [1, 'not_supported'],
      ]);
      expect(planned.seo).toEqual([]);
    }
  });

  it('a refused cell keeps the check’s code as text, apart from the closed refusal codes, and the row’s other cells plan', () => {
    const cells = [
      seoCell('seo:title', G, { op: 'set', value: 'x'.repeat(161) }),
      seoCell('seo:ogImageUrl', C, { op: 'set', value: 'javascript:x' }),
      seoCell('seo:description', G, { op: 'inherit' }),
      seoCell('seo:ogTitle', C, { op: 'set', value: 'Fine' }),
      { scope: C, field: 'name', op: { op: 'set', value: 'Wiertarka' } } as ProductImportCell,
    ];
    const answers: SeoImportAnswers = new Map([
      [0, { ok: false, code: 'too_long' }],
      [1, { ok: false, code: 'unsafe_url' }],
      [2, { ok: false, code: 'inherit_at_global' }],
      [3, { ok: true, op: { op: 'set', value: 'Fine' } }],
    ]);
    const planned = planIntegrationCells(state, cells, undefined, 'import', { answers });
    expect(planned.seoRefused).toEqual([
      { index: 0, code: 'too_long' },
      { index: 1, code: 'unsafe_url' },
      { index: 2, code: 'inherit_at_global' },
    ]);
    expect(planned.refused).toEqual([]);
    expect(planned.seo).toEqual([{ scope: C, changes: { ogTitle: { op: 'set', value: 'Fine' } }, indexes: { ogTitle: 3 } }]);
    expect(planned.plans.map((plan) => plan.changedFields)).toEqual([['name']]);
  });

  it('a channel the product is not in is the planner’s SCOPE_INVALID, whatever the check answered', () => {
    const planned = planIntegrationCells(state, [seoCell('seo:title', { level: 'channel', channelId: STRANGER })], undefined, 'import', {
      answers: accept({ op: 'set', value: 'Value' }),
    });
    expect(planned.refused.map((r) => r.code)).toEqual(['SCOPE_INVALID']);
    expect(planned.seo).toEqual([]);
  });

  it('recognises exactly the families of the column table: another seo:<x> is not_supported, an added row is accepted', () => {
    const cells = [seoCell('seo:keywords', G), seoCell('seo:testOnly', G)];
    const answers = accept({ op: 'set', value: 'Value' }, { op: 'set', value: 'Value' });
    expect(planIntegrationCells(state, cells, undefined, 'import', { answers }).refused.map((r) => [r.index, r.code])).toEqual([
      [0, 'not_supported'],
      [1, 'not_supported'],
    ]);
    const columns: readonly SeoFileColumn[] = [...SEO_PRODUCT_FILE_COLUMNS, { field: 'testOnly', column: 'seo:testOnly', position: 8, nullCell: 'not_emptyable' }];
    const planned = planIntegrationCells(state, cells, undefined, 'import', { answers, columns });
    expect(planned.refused.map((r) => [r.index, r.code])).toEqual([[0, 'not_supported']]);
    expect(planned.seo).toEqual([{ scope: G, changes: { testOnly: { op: 'set', value: 'Value' } }, indexes: { testOnly: 1 } }]);
  });

  it('a cell the check gave no answer for is not_supported (the step did not run: SEO was not there)', () => {
    const planned = planIntegrationCells(state, [seoCell('seo:title', G)], undefined, 'import', { answers: new Map() });
    expect(planned.refused.map((r) => r.code)).toEqual(['not_supported']);
  });

  it('is pure: synchronous, given data only', () => {
    const result = planImport(state, [seoCell('seo:title', G)], undefined, 'import', { answers: accept({ op: 'set', value: 'Value' }) });
    expect(result).not.toBeInstanceOf(Promise);
    expect(planImport.length).toBe(5);
  });

  it('a cell equal to the stored own value writes nothing (FR-006); the rest carries the stored value as its before', () => {
    const planned = planIntegrationCells(
      state,
      [seoCell('seo:title', G, { op: 'set', value: 'Same' }), seoCell('seo:description', G, { op: 'empty' }), seoCell('seo:ogTitle', G, { op: 'set', value: 'New' })],
      undefined,
      'import',
      { answers: accept({ op: 'set', value: 'Same' }, { op: 'empty' }, { op: 'set', value: 'New' }) },
    );
    const writes = seoWritesOf(planned.seo[0]!, { title: { own: 'Same' }, description: { own: { empty: true } }, ogTitle: { inherited: true } });
    expect(writes).toEqual({ scope: G, changes: { ogTitle: { op: 'set', value: 'New' } }, before: { ogTitle: { inherited: true } } });
    expect(seoWritesOf(planned.seo[0]!, { title: { own: 'Same' }, description: { own: { empty: true } }, ogTitle: { own: 'New' } })).toBeNull();
  });

  it('the hook data carries seo:<field> in each scope’s after, and seo with seo:<field> in its changedFields (OQ-7 B)', () => {
    const cells = [{ scope: C, field: 'name', op: { op: 'set', value: 'Wiertarka' } } as ProductImportCell, seoCell('seo:title', C, { op: 'set', value: 'T' }), seoCell('seo:description', G, { op: 'empty' })];
    const planned = planImport(state, cells, undefined, 'import', { answers: new Map([[1, { ok: true, op: { op: 'set', value: 'T' } }], [2, { ok: true, op: { op: 'empty' } }]]) });
    const writes = planned.seo.map((entry) => seoWritesOf(entry, {})!);
    expect(planned.hookScopes([], writes)).toEqual([
      { scope: C, after: { name: 'Wiertarka', 'seo:title': 'T' }, changedFields: ['name', 'seo', 'seo:title'] },
      { scope: G, after: { 'seo:description': null }, changedFields: ['seo', 'seo:description'] },
    ]);
  });
});
