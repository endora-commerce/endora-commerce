import { describe, expect, it } from 'vitest';
import type { FormLayoutDetail, FormLayoutOverrideRowDto } from '@endora-commerce/contracts';
import {
  baselineOf,
  changedKeys,
  draftIssues,
  fieldIssuesOf,
  layoutSections,
  moveField,
  previewForm,
  resetKind,
  slotRowsOf,
  toInput,
  type LayoutDraft,
} from './form-layout-draft.js';

/**
 * `specs/193-admin-form-extensions/` WP-L2 — the operator screen's pure half:
 * the draft over the detail's rows, what a Save sends, the checks it runs
 * before sending (FR-092), the layout the reorder and the preview read
 * (D-300.14, operator over code per key), and the slot rows' `orphaned`,
 * which only the screen can see (D-300.17).
 */

function row(fieldKey: string, patch: Partial<FormLayoutOverrideRowDto> = {}): FormLayoutOverrideRowDto {
  return {
    id: `row-${fieldKey}`,
    formId: 'organization.edit',
    fieldKey,
    labels: null,
    helps: null,
    placeholders: null,
    section: null,
    before: null,
    after: null,
    hidden: false,
    readOnly: false,
    version: 7,
    updatedAt: '2026-11-30T10:00:00.000Z',
    ...patch,
  };
}

type Field = FormLayoutDetail['fields'][number];
const ALL = ['label', 'help', 'placeholder', 'position', 'hidden', 'readOnly'] as const;

function field(key: string, section: string, patch: Partial<Field> = {}): Field {
  return {
    key,
    core: { section, required: false },
    code: [],
    operator: null,
    accepts: [...ALL],
    locks: [],
    status: 'active',
    notices: [],
    ...patch,
  };
}

const DETAIL: FormLayoutDetail = {
  id: 'organization.edit',
  fieldSet: 'organization',
  mode: 'edit',
  ownerPresent: true,
  sections: [
    { key: 'identity', keys: ['name', 'taxId', 'phone'] },
    { key: 'extra', keys: ['parentId'] },
  ],
  fields: [
    field('name', 'identity', { core: { section: 'identity', required: true }, locks: [{ kind: 'hidden', reason: 'required' }] }),
    field('taxId', 'identity', {
      code: [{ module: 'acme_overlay', origin: 'deployment', kinds: ['label'], values: { label: { source: 'code', module: 'acme_overlay', key: 'labels.nip' } } }],
      operator: row('taxId', { labels: { en: 'VAT number', pl: 'NIP' } }),
    }),
    field('phone', 'identity', {
      code: [{ module: 'acme_overlay', origin: 'deployment', kinds: ['position'], values: { position: { section: 'extra' } } }],
    }),
    field('parentId', 'extra'),
    field('legacyCode', 'identity', { core: null, accepts: [], status: 'orphaned', operator: row('legacyCode', { hidden: true }) }),
  ],
  slots: [
    { key: 'acme_erp.code', operator: row('acme_erp.code', { hidden: true }), accepts: ['label', 'help', 'position', 'hidden'], status: 'active', notices: [] },
    { key: 'acme_gone.note', operator: row('acme_gone.note', { hidden: true }), accepts: ['label', 'help', 'position', 'hidden'], status: 'active', notices: [] },
    { key: 'acme_off.flag', operator: row('acme_off.flag', { hidden: true }), accepts: ['label', 'help', 'position', 'hidden'], status: 'owner-absent', notices: [] },
  ],
};

describe('the draft', () => {
  it('starts from the stored rows, and nothing changed', () => {
    const baseline = baselineOf(DETAIL);
    expect(baseline['taxId']!.labels).toEqual({ en: 'VAT number', pl: 'NIP' });
    expect(baseline['name']!.labels).toEqual({});
    expect(changedKeys(DETAIL, baseline, baseline)).toEqual([]);
  });

  it('sends each changed key as its whole state, with the version it read (0 for no row)', () => {
    const baseline = baselineOf(DETAIL);
    const draft: LayoutDraft = {
      ...baseline,
      name: { ...baseline['name']!, labels: { en: ' Company ', pl: ' ', de: 'Firma' } },
      taxId: { ...baseline['taxId']!, hidden: true },
    };
    const keys = changedKeys(DETAIL, baseline, draft);
    expect(keys).toEqual(['name', 'taxId']);
    expect(keys.map((key) => toInput(DETAIL, key, draft[key]!))).toEqual([
      { key: 'name', version: 0, labels: { en: 'Company', de: 'Firma' } },
      { key: 'taxId', version: 7, labels: { en: 'VAT number', pl: 'NIP' }, hidden: true },
    ]);
  });

  it('sends a key whose every kind was cleared with nothing set, which deletes its row', () => {
    const baseline = baselineOf(DETAIL);
    const draft = { ...baseline, taxId: resetKind(baseline['taxId']!, 'label') };
    expect(toInput(DETAIL, 'taxId', draft['taxId']!)).toEqual({ key: 'taxId', version: 7 });
  });

  it('refuses a text without English, and one over its budget in any language, before any request (FR-092, issue #2599)', () => {
    const baseline = baselineOf(DETAIL);
    const draft: LayoutDraft = {
      ...baseline,
      name: { ...baseline['name']!, labels: { en: ' ', pl: 'Firma' } },
      phone: { ...baseline['phone']!, helps: { en: 'short', de: 'x'.repeat(281) } },
    };
    expect(draftIssues(draft, ['name', 'phone'])).toEqual([
      { key: 'name', kind: 'label', code: 'language-missing' },
      { key: 'phone', kind: 'help', code: 'too-long' },
    ]);
    expect(draftIssues({ ...baseline, name: { ...baseline['name']!, labels: { en: 'Company' } } }, ['name'])).toEqual([]);
  });

  it('maps the server’s fields.<i>.<kind> details back onto the keys it sent', () => {
    const sent = [toInput(DETAIL, 'name', baselineOf(DETAIL)['name']!), toInput(DETAIL, 'taxId', baselineOf(DETAIL)['taxId']!)];
    expect(
      fieldIssuesOf(sent, [
        { path: 'fields.1.hidden', code: 'required-not-fillable' },
        { path: 'fields.0.key', code: 'unknown-field' },
        { path: 'formId', code: 'unknown-form' },
      ]),
    ).toEqual([
      { key: 'taxId', kind: 'hidden', code: 'required-not-fillable' },
      { key: 'name', kind: 'key', code: 'unknown-field' },
    ]);
  });
});

describe('the layout the reorder and the preview read (D-300.14)', () => {
  it('applies code moves, and an operator position over the code one for the same key', () => {
    const baseline = baselineOf(DETAIL);
    expect(layoutSections(DETAIL, baseline)).toEqual([
      { key: 'identity', keys: ['name', 'taxId'] },
      { key: 'extra', keys: ['parentId', 'phone'] },
    ]);
    const draft = { ...baseline, phone: { ...baseline['phone']!, position: { before: 'name' } } };
    expect(layoutSections(DETAIL, draft)[0]).toEqual({ key: 'identity', keys: ['phone', 'name', 'taxId'] });
  });

  it('moves a field before its previous neighbour or after its next one, and not past either end', () => {
    const baseline = baselineOf(DETAIL);
    const up = moveField(DETAIL, baseline, 'taxId', -1);
    expect(up?.['taxId']?.position).toEqual({ before: 'name' });
    expect(layoutSections(DETAIL, up!)[0]?.keys).toEqual(['taxId', 'name']);
    const down = moveField(DETAIL, baseline, 'name', 1);
    expect(down?.['name']?.position).toEqual({ after: 'taxId' });
    expect(moveField(DETAIL, baseline, 'name', -1)).toBeNull();
  });

  it('previews operator text over code text, hidden and read-only added, required never hidden', () => {
    const baseline = baselineOf(DETAIL);
    const draft: LayoutDraft = {
      ...baseline,
      name: { ...baseline['name']!, hidden: true, readOnly: true },
      parentId: { ...baseline['parentId']!, hidden: true },
      'acme_erp.code': { ...baseline['acme_erp.code']!, labels: { en: 'ERP', pl: 'ERP' } },
    };
    const preview = previewForm(DETAIL, draft);
    const byKey = new Map(preview.fields.map((f) => [f.key, f]));
    expect(byKey.get('taxId')?.label).toEqual({ source: 'operator', text: { en: 'VAT number', pl: 'NIP' } });
    expect(byKey.get('name')).toMatchObject({ hidden: false, readOnly: true });
    expect(byKey.get('parentId')).toMatchObject({ hidden: true });
    expect(byKey.get('phone')).toMatchObject({ section: 'extra' });
    expect(preview.slots?.find((slot) => slot.key === 'acme_erp.code')).toMatchObject({
      hidden: true,
      label: { source: 'operator', text: { en: 'ERP', pl: 'ERP' } },
    });
    // A row the server no longer applies is not previewed either.
    expect(preview.slots?.some((slot) => slot.key === 'acme_off.flag')).toBe(false);
  });
});

describe('slot rows (D-300.17)', () => {
  it('lists an active row that no present, permitted contribution declares as orphaned, and a contributed slot with no row', () => {
    const rows = slotRowsOf(DETAIL, [{ key: 'acme_erp.code' }, { key: 'acme_erp.region' }]);
    expect(rows.map((slot) => [slot.key, slot.status, slot.contributed])).toEqual([
      ['acme_erp.code', 'active', true],
      ['acme_erp.region', 'active', true],
      ['acme_gone.note', 'orphaned', false],
      ['acme_off.flag', 'owner-absent', false],
    ]);
  });
});
