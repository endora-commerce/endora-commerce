import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  AdminFormDeclarationSchema,
  FieldSetDeclarationSchema,
  PRESENTATION_OVERRIDES,
  type FieldDeclaration,
  type FieldKeyOf,
  type SectionKeyOf,
} from './admin-forms.js';
import { PRODUCT_FIELD_SET, PRODUCT_FORMS } from './product-form.js';

/**
 * `specs/193-admin-form-extensions/` WP-P1, T053 / T055 (FR-120, FR-082;
 * `contracts/product-editor-adoption.md` §1) — the product field set's keys are
 * the ones the contract fixes, the existing zone `fieldPath` strings among
 * them, and the one form `catalog` will render lays them out in the editor's
 * sections. That the declaration agrees with the write bodies, and that every
 * key's `accepts` is enforceable by its writers, is `catalog`'s test
 * (`expectFieldSetMatchesSchemas`, `expectFieldSetWriters`), which knows them.
 */

const KEYS = [
  'type',
  'attributeSetId',
  'name',
  'urlKey',
  'description',
  'status',
  'audience',
  'window',
  'categories',
  'gallery',
  'attachments',
  'attributeValues.*',
] as const;

/** The keys a section work package has widened past presentation, with its writers registered (D-300.35). */
const WIDENED = new Set<string>(['name', 'urlKey', 'description', 'status']);

describe('PRODUCT_FIELD_SET (FR-120)', () => {
  it('declares the keys of contract §1, in order, owned by catalog', () => {
    expect(PRODUCT_FIELD_SET.id).toBe('product');
    expect(PRODUCT_FIELD_SET.ownerModuleId).toBe('catalog');
    expect(PRODUCT_FIELD_SET.fields.map((field) => field.key)).toEqual(KEYS);
    expectTypeOf<FieldKeyOf<typeof PRODUCT_FIELD_SET>>().toEqualTypeOf<(typeof KEYS)[number]>();
  });

  it('keeps the existing zone fieldPath strings as keys, so product.editor.field.after is unchanged (FR-082)', () => {
    const keys = new Set<string>(PRODUCT_FIELD_SET.fields.map((field) => field.key));
    for (const fieldPath of ['name', 'description', 'categories', 'gallery', 'attachments']) expect(keys.has(fieldPath)).toBe(true);
    // A zone mount's `attributeValues.<key>` is a member of the family.
    expect(keys.has('attributeValues.*')).toBe(true);
  });

  it('is a valid declaration (the Zod twin the manifest is parsed with)', () => {
    expect(FieldSetDeclarationSchema.safeParse(PRODUCT_FIELD_SET).success).toBe(true);
  });

  it('invites presentation kinds only on a field not widened yet: no server-enforced kind until every writer of the field projects it (I-5)', () => {
    const presentation = new Set<string>(PRESENTATION_OVERRIDES);
    for (const field of PRODUCT_FIELD_SET.fields as readonly FieldDeclaration[]) {
      if (WIDENED.has(field.key) || field.key === 'attributeValues.*') continue;
      expect(field.accepts.filter((kind) => !presentation.has(kind)), field.key).toEqual([]);
      expect(field.writePermission, field.key).toBeUndefined();
    }
  });

  it('widens the Content fields and the Availability status, and only them, to validation and writePermission (WP-P2 T110, WP-P3 T112, D-300.35)', () => {
    const presentation = new Set<string>(PRESENTATION_OVERRIDES);
    for (const field of PRODUCT_FIELD_SET.fields as readonly FieldDeclaration[]) {
      if (!WIDENED.has(field.key)) continue;
      expect(field.accepts.filter((kind) => !presentation.has(kind)), field.key).toEqual(['validation', 'writePermission']);
      // The owner guards none of them itself: a deployment may.
      expect(field.writePermission, field.key).toBeUndefined();
    }
  });
});

describe('the attribute family (D-300.38, D-300.88)', () => {
  it('accepts label, help, position and — from WP-P7b — validation; never hidden, read-only or a writePermission: a member may be required by data composition cannot see', () => {
    const family = PRODUCT_FIELD_SET.fields.find((field) => field.key === 'attributeValues.*')!;
    expect([...family.accepts]).toEqual(['label', 'help', 'position', 'validation']);
    expect((family as FieldDeclaration).writePermission).toBeUndefined();
  });
});

describe('PRODUCT_FORMS.edit (product.edit)', () => {
  it('lays every key out once, in the editor’s sections', () => {
    const form = PRODUCT_FORMS.edit;
    expect(AdminFormDeclarationSchema.safeParse(form).success).toBe(true);
    expect(form).toMatchObject({ id: 'product.edit', fieldSet: 'product', mode: 'edit' });
    expect(form.sections.map((section) => [section.key, [...section.keys]])).toEqual([
      ['identity', ['type', 'attributeSetId']],
      ['content', ['name', 'urlKey', 'description']],
      ['availability', ['status', 'audience', 'window']],
      ['categories', ['categories']],
      ['media', ['gallery', 'attachments']],
      ['attributes', ['attributeValues.*']],
    ]);
    expect(form.sections.flatMap((section) => section.keys).sort()).toEqual([...KEYS].sort());
    expectTypeOf<SectionKeyOf<typeof form>>().toEqualTypeOf<'identity' | 'content' | 'availability' | 'categories' | 'media' | 'attributes'>();
  });
});
