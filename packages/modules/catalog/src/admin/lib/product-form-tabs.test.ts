import { describe, expect, it } from 'vitest';
import { PRODUCT_FORMS, formLayout, type FormLayoutSection } from '@endora-commerce/contracts';
import { PRODUCT_FORM_SECTION_TABS, keepWithinTabs } from './product-form-tabs.js';

/**
 * `specs/193-admin-form-extensions/` D-300.82 (FR-128) — the product editor's sections belong to
 * tabs, and an effective `position` is honoured only inside the tab of the field's declared
 * section. A field moved to another tab keeps its declared section and order; a slot laid out on
 * Media or Attributes goes after the last Details field. What was kept is reported, for the notice.
 */

const field = (key: string) => ({ kind: 'field' as const, key });
const slot = (key: string) => ({ kind: 'slot' as const, key });

/** `product.edit` laid out as declared, nothing moved. */
const declared = (): FormLayoutSection[] => PRODUCT_FORMS.edit.sections.map((section) => ({ key: section.key, items: section.keys.map(field) }));

describe('the product editor tab map (D-300.82)', () => {
  it('names a tab for every section of product.edit, and no section the form does not declare', () => {
    expect(Object.keys(PRODUCT_FORM_SECTION_TABS).sort()).toEqual(PRODUCT_FORMS.edit.sections.map((section) => section.key).sort());
    expect(PRODUCT_FORM_SECTION_TABS).toEqual({
      identity: 'details',
      content: 'details',
      availability: 'details',
      categories: 'details',
      media: 'media',
      attributes: 'attributes',
    });
  });

  it('leaves a layout with no move across tabs exactly as it is, and reports nothing', () => {
    const laid = declared();
    expect(keepWithinTabs(PRODUCT_FORMS.edit, laid)).toEqual({ sections: laid, kept: { fields: [], slots: [] } });
  });

  it('honours a move within a tab: window into Categories, attachments before gallery', () => {
    const laid: FormLayoutSection[] = [
      { key: 'identity', items: [field('type'), field('attributeSetId')] },
      { key: 'content', items: [field('name'), field('urlKey'), field('description')] },
      { key: 'availability', items: [field('status'), field('audience')] },
      { key: 'categories', items: [field('window'), field('categories')] },
      { key: 'media', items: [field('attachments'), field('gallery')] },
    ];
    expect(keepWithinTabs(PRODUCT_FORMS.edit, laid)).toEqual({ sections: laid, kept: { fields: [], slots: [] } });
  });

  it('keeps a Details field moved onto Media in its declared section, at its declared place', () => {
    const laid: FormLayoutSection[] = [
      { key: 'identity', items: [field('type'), field('attributeSetId')] },
      { key: 'content', items: [field('urlKey'), field('description')] },
      { key: 'availability', items: [field('status'), field('audience'), field('window')] },
      { key: 'categories', items: [field('categories')] },
      { key: 'media', items: [field('name'), field('gallery'), field('attachments')] },
    ];
    const { sections, kept } = keepWithinTabs(PRODUCT_FORMS.edit, laid);
    expect(sections.find((section) => section.key === 'content')!.items).toEqual([field('name'), field('urlKey'), field('description')]);
    expect(sections.find((section) => section.key === 'media')!.items).toEqual([field('gallery'), field('attachments')]);
    expect(kept).toEqual({ fields: [{ key: 'name', placedIn: 'media' }], slots: [] });
  });

  it('keeps a Media field moved into Details on Media, at its declared place', () => {
    const laid: FormLayoutSection[] = [
      { key: 'identity', items: [field('type'), field('attributeSetId')] },
      { key: 'content', items: [field('name'), field('gallery'), field('urlKey'), field('description')] },
      { key: 'availability', items: [field('status'), field('audience'), field('window')] },
      { key: 'categories', items: [field('categories')] },
      { key: 'media', items: [field('attachments')] },
    ];
    const { sections, kept } = keepWithinTabs(PRODUCT_FORMS.edit, laid);
    expect(sections.find((section) => section.key === 'content')!.items).toEqual([field('name'), field('urlKey'), field('description')]);
    expect(sections.find((section) => section.key === 'media')!.items).toEqual([field('gallery'), field('attachments')]);
    expect(kept).toEqual({ fields: [{ key: 'gallery', placedIn: 'content' }], slots: [] });
  });

  it('brings back a section the move emptied, in declared order', () => {
    const laid: FormLayoutSection[] = [
      { key: 'identity', items: [field('type'), field('attributeSetId')] },
      { key: 'content', items: [field('name'), field('urlKey'), field('description')] },
      { key: 'availability', items: [field('status'), field('audience'), field('window'), field('categories')] },
      { key: 'media', items: [field('attachments')] },
      { key: 'attributes', items: [field('gallery'), field('attributeValues.*')] },
    ];
    const { sections, kept } = keepWithinTabs(PRODUCT_FORMS.edit, laid);
    expect(sections.map((section) => section.key)).toEqual(['identity', 'content', 'availability', 'media', 'attributes']);
    expect(sections.find((section) => section.key === 'media')!.items).toEqual([field('gallery'), field('attachments')]);
    expect(kept.fields).toEqual([{ key: 'gallery', placedIn: 'attributes' }]);
  });

  it('moves a slot laid out on Media or Attributes after the last Details field, and reports it', () => {
    const laid: FormLayoutSection[] = [
      { key: 'identity', items: [field('type'), field('attributeSetId')] },
      { key: 'content', items: [field('name'), field('urlKey'), field('description')] },
      { key: 'availability', items: [field('status'), field('audience'), field('window')] },
      { key: 'categories', items: [field('categories'), slot('acme.ok')] },
      { key: 'media', items: [field('gallery'), slot('acme.erp'), field('attachments')] },
      { key: 'attributes', items: [field('attributeValues.*'), slot('acme.attr')] },
    ];
    const { sections, kept } = keepWithinTabs(PRODUCT_FORMS.edit, laid);
    expect(sections.find((section) => section.key === 'categories')!.items).toEqual([field('categories'), slot('acme.ok'), slot('acme.erp'), slot('acme.attr')]);
    expect(sections.find((section) => section.key === 'media')!.items).toEqual([field('gallery'), field('attachments')]);
    expect(sections.find((section) => section.key === 'attributes')!.items).toEqual([field('attributeValues.*')]);
    expect(kept).toEqual({
      fields: [],
      slots: [
        { key: 'acme.erp', placedIn: 'media' },
        { key: 'acme.attr', placedIn: 'attributes' },
      ],
    });
  });

  it('puts such a slot in the last Details section still laid out when the later ones are empty', () => {
    const laid: FormLayoutSection[] = [
      { key: 'identity', items: [field('type')] },
      { key: 'content', items: [field('name')] },
      { key: 'media', items: [slot('acme.erp')] },
    ];
    const { sections, kept } = keepWithinTabs(PRODUCT_FORMS.edit, laid);
    expect(sections).toEqual([
      { key: 'identity', items: [field('type')] },
      { key: 'content', items: [field('name'), slot('acme.erp')] },
    ]);
    expect(kept.slots).toEqual([{ key: 'acme.erp', placedIn: 'media' }]);
  });

  it('sends a slot anchored on a field moved across tabs after the last Details field: it was laid out off Details (D-300.82)', () => {
    // `name` moved onto Media, a slot anchored after it laid out beside it there.
    const laid: FormLayoutSection[] = [
      { key: 'identity', items: [field('type'), field('attributeSetId')] },
      { key: 'content', items: [field('urlKey'), field('description')] },
      { key: 'availability', items: [field('status'), field('audience'), field('window')] },
      { key: 'categories', items: [field('categories')] },
      { key: 'media', items: [field('gallery'), field('name'), slot('acme.afterName'), field('attachments')] },
    ];
    const { sections, kept } = keepWithinTabs(PRODUCT_FORMS.edit, laid);
    expect(sections.find((section) => section.key === 'content')!.items).toEqual([field('name'), field('urlKey'), field('description')]);
    expect(sections.find((section) => section.key === 'categories')!.items).toEqual([field('categories'), slot('acme.afterName')]);
    expect(sections.find((section) => section.key === 'media')!.items).toEqual([field('gallery'), field('attachments')]);
    expect(kept).toEqual({ fields: [{ key: 'name', placedIn: 'media' }], slots: [{ key: 'acme.afterName', placedIn: 'media' }] });
  });

  // T065e (WP-P7a, D-300.82, D-300.85): the attribute family is one item of the Attributes tab.
  it('keeps the attribute family moved to Content on Attributes, and reports it', () => {
    const laid: FormLayoutSection[] = [
      { key: 'identity', items: [field('type'), field('attributeSetId')] },
      { key: 'content', items: [field('name'), field('attributeValues.*'), field('urlKey'), field('description')] },
      { key: 'availability', items: [field('status'), field('audience'), field('window')] },
      { key: 'categories', items: [field('categories')] },
      { key: 'media', items: [field('gallery'), field('attachments')] },
    ];
    const { sections, kept } = keepWithinTabs(PRODUCT_FORMS.edit, laid);
    expect(sections.find((section) => section.key === 'content')!.items).toEqual([field('name'), field('urlKey'), field('description')]);
    expect(sections.find((section) => section.key === 'attributes')!.items).toEqual([field('attributeValues.*')]);
    expect(kept).toEqual({ fields: [{ key: 'attributeValues.*', placedIn: 'content' }], slots: [] });
  });

  it('sends a slot anchored on an attribute member after the last Details field, laid out beside the family', () => {
    const laid = formLayout({
      sections: PRODUCT_FORMS.edit.sections,
      slots: [{ moduleId: 'acme', key: 'afterColor', anchor: { field: 'attributeValues.color', position: 'after' }, weight: 0 }],
    });
    expect(laid.find((section) => section.key === 'attributes')!.items).toEqual([field('attributeValues.*'), slot('acme.afterColor')]);
    const { sections, kept } = keepWithinTabs(PRODUCT_FORMS.edit, laid);
    expect(sections.find((section) => section.key === 'categories')!.items).toEqual([field('categories'), slot('acme.afterColor')]);
    expect(sections.find((section) => section.key === 'attributes')!.items).toEqual([field('attributeValues.*')]);
    expect(kept.slots).toEqual([{ key: 'acme.afterColor', placedIn: 'attributes' }]);
  });
});
