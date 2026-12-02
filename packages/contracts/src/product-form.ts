// The product field set and its admin form — `specs/193-admin-form-extensions/`
// WP-P1 (FR-120, FR-082; `contracts/product-editor-adoption.md` §1).
//
// The product editor's fields, under the keys contract §1 fixes. Where a
// `product.editor.field.after` zone mount already names a field, its
// `fieldPath` string **is** the key (`name`, `description`, `categories`,
// `gallery`, `attachments`, and the family `attributeValues.<key>`), so the
// zone and its external contributors are unchanged (FR-082). A key is neither
// the editor's internal `EditorField` path (`product:categoryIds`) nor the wire
// name of a write body (`categoryIds`, `attributes.<key>`): `catalog` keeps both
// maps, and its tests hold this declaration to the admin create body and the
// editor's scoped save through them (`expectFieldSetMatchesSchemas`).
//
// Declared first, rendered later (R-23): WP-P1 declares the set and registers
// its writers; WP-P2 to WP-P7 swap the editor's sections one by one. WP-P2
// (Content) is the first to render the form, so `catalog`'s manifest lists it
// from there (D-300.37).
//
// Field-set and form ids are frozen identities; keys and section keys are
// stable; `accepts` may widen (contract-surface rows, form-field-declaration §5).

import { defineAdminForm, defineFieldSet } from './admin-forms.js';
import { PRODUCT_DESCRIPTION_MAX, PRODUCT_NAME_MAX, productStatusSchema, productTypeSchema } from './catalog.js';
import { SCOPED_TEXT_ATTRIBUTE_MAX } from './product-scoped-values.js';
import { PRODUCT_URL_KEY_MAX } from './product-url-keys.js';

/**
 * What every product field invites, before a server-enforced kind is added.
 *
 * Presentation only, on every field not widened yet, and that is the owner's I-5 argument
 * rather than a placeholder (`contracts/field-rules.md` §2): `validation`,
 * `requiredWhen` and `writePermission` are invited only on a field **every**
 * bus writer of which projects it, and each product field has a writer that is
 * not registered yet — the duplicate (`product.duplicate`) copies them all, the
 * copy to channels, the per-channel scope rows, the URL-key and media writes
 * and the merge's audience reassignment each change some. `catalog`'s
 * `product-writers.test.ts` derives them from its sources (D-300.49). A field
 * widens in the section work package that adopts it, which registers its
 * remaining writers as rule-check-only writers (FR-113, D-300.35).
 *
 * The kinds are the ones the editor's renderer seam can honour
 * (`product-editor-adoption.md` §3): a label and help the kit hands
 * `EditorField`, a position, and — for a field that is not required on create —
 * hiding it; a read-only override on top of the editor's own scope rules
 * (`presentationReadOnly`). No `placeholder`, `default`, `control`, `behaviour`
 * or `visibleWhen`: the seam does not carry them, and `accepts` widens
 * compatibly when it does.
 */
const FIELD_ACCEPTS = ['label', 'help', 'position', 'hidden', 'readOnly'] as const;
/** A field required on create may not be hidden (`accepts-hidden-on-required`). */
const REQUIRED_FIELD_ACCEPTS = ['label', 'help', 'position', 'readOnly'] as const;

/**
 * WP-P2 (Content; T110, D-300.35): `name`, `description` and `urlKey` widen past presentation,
 * because every bus writer of them is now registered — the create and the update, both scoped
 * writers, the duplicate (a scoped create, its copied overrides and the slug it derives included),
 * the copy to other channels and the URL-key write. A deployment may tighten them (`validation`,
 * held per scope, FR-124) and guard them (`writePermission`, asked of an actor's changed fields
 * only), which is what US10 scenario 3 needs. No `requiredWhen`: no case asks for one.
 */
const CONTENT_FIELD_ACCEPTS = [...FIELD_ACCEPTS, 'validation', 'writePermission'] as const;
const CONTENT_REQUIRED_FIELD_ACCEPTS = [...REQUIRED_FIELD_ACCEPTS, 'validation', 'writePermission'] as const;

/**
 * WP-P3 (Availability; T112, D-300.35, D-300.36): `status` widens likewise, now that its last bus
 * writer, the per-channel scopes write (`product.scopes.update`), is registered beside the create,
 * the update, both scoped writers, the bulk edit's item and the duplicate. A deployment may narrow
 * its `options` (held per scope, FR-124) and guard it with a `writePermission`. `audience` and
 * `window` are composites, which admit no tightening: they stay presentation only.
 */
const AVAILABILITY_STATUS_ACCEPTS = [...FIELD_ACCEPTS, 'validation', 'writePermission'] as const;

/** The product field set (owner: `catalog`). */
export const PRODUCT_FIELD_SET = defineFieldSet({
  id: 'product',
  ownerModuleId: 'catalog',
  fields: [
    // Identity. The type is fixed at create and shown read-only after it.
    { key: 'type', type: 'enum', options: productTypeSchema.options, required: true, accepts: ['label', 'help', 'position'] },
    // Optional on create: the system Default Set is used when the body names none.
    { key: 'attributeSetId', type: 'reference', references: 'attribute_set', required: false, accepts: FIELD_ACCEPTS },

    // Content — scoped (Global, Channel, Channel × language).
    { key: 'name', type: 'string', required: true, bounds: { minLength: 1, maxLength: PRODUCT_NAME_MAX }, accepts: CONTENT_REQUIRED_FIELD_ACCEPTS },
    // Derived from the name on create; written by the scoped save and the URL-key screen.
    { key: 'urlKey', type: 'string', required: false, bounds: { maxLength: PRODUCT_URL_KEY_MAX }, accepts: CONTENT_FIELD_ACCEPTS },
    // Required on the create body, where `null` is "none": not required.
    { key: 'description', type: 'string', required: false, bounds: { maxLength: PRODUCT_DESCRIPTION_MAX }, accepts: CONTENT_FIELD_ACCEPTS },

    // Availability — scoped. Optional on create, which starts a product `inactive`. Widened in WP-P3.
    { key: 'status', type: 'enum', options: productStatusSchema.options, required: false, accepts: AVAILABILITY_STATUS_ACCEPTS },
    // `{ visibility, allowedOrganizationIds }` — composite, so no tightening and no control.
    { key: 'audience', type: 'composite', required: false, accepts: FIELD_ACCEPTS },
    // `{ from, until }` — composite likewise.
    { key: 'window', type: 'composite', required: false, accepts: FIELD_ACCEPTS },

    // Categories — global only. Required on the create body, where `[]` is "none".
    { key: 'categories', type: 'reference[]', references: 'category', required: false, accepts: FIELD_ACCEPTS },

    // Media & files — each a section of several scoped fields, rendered by its own component.
    { key: 'gallery', type: 'composite', required: false, accepts: ['label', 'help', 'position', 'hidden'] },
    { key: 'attachments', type: 'composite', required: false, accepts: ['label', 'help', 'position', 'hidden'] },

    // The attribute values, one member per attribute of the product's set (FR-123): a member's
    // type is its attribute definition's, data rather than code. The declaration states the text
    // member's — the one with a core bound, the cap of a text attribute at any scope.
    //
    // No `hidden` and no `readOnly` (D-300.38): a member may be required by its attribute
    // definition, which is data composition cannot see, and core refuses an update that leaves a
    // required attribute empty — hiding one, or making it read-only, could leave a product that
    // cannot be saved.
    //
    // WP-P7b (T113, D-300.35, D-300.88): `validation`, now that every bus writer of a member is
    // registered and projects it — the create, the update and the bulk edit's item (through
    // `ProductUpdateHookData.changedAttributeKeys`), both scoped writers, the duplicate and the
    // copy to other channels. A language-scoped member is held language by language. An override
    // names a member (`product.attributeValues.<code>`): `validation` on the family's own key is
    // refused at composition, because a member's type is data and no write has a value at
    // `attributeValues.*` (D-300.89). A member's `validation` takes no `required` (D-300.92): whether
    // it applies to a product is its attribute set's, and the attribute's Required setting binds that.
    {
      key: 'attributeValues.*',
      type: 'string',
      required: false,
      bounds: { maxLength: SCOPED_TEXT_ATTRIBUTE_MAX },
      accepts: ['label', 'help', 'position', 'validation'],
    },
  ],
});

/**
 * The form the product editor renders: `product.edit`, in the editor's own
 * sections (`product-editor-adoption.md` §1). Listed in `catalog`'s manifest
 * from WP-P2, whose *Content* section is the first the editor renders through
 * `DeclaredFormSection` (D-300.37); the other sections adopt one merge request
 * at a time, and until then accept no override.
 */
export const PRODUCT_FORMS = {
  edit: defineAdminForm({
    id: 'product.edit',
    fieldSet: 'product',
    mode: 'edit',
    sections: [
      { key: 'identity', keys: ['type', 'attributeSetId'] },
      { key: 'content', keys: ['name', 'urlKey', 'description'] },
      { key: 'availability', keys: ['status', 'audience', 'window'] },
      { key: 'categories', keys: ['categories'] },
      { key: 'media', keys: ['gallery', 'attachments'] },
      { key: 'attributes', keys: ['attributeValues.*'] },
    ],
  }),
} as const;
