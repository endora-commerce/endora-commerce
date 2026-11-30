// The opportunity field set and its admin forms — `specs/193-admin-form-extensions/`
// WP-E4 (FR-001, FR-080; `contracts/form-field-declaration.md` §4).
//
// The keys are the admin write contract's, field by field:
// `AdminCreateOpportunityBodySchema` and `AdminUpdateOpportunityBodySchema`,
// which `crm`'s tests hold this declaration to (`expectFieldSetMatchesSchemas`).
// Custom-field values are not here: they are operator-defined fields, a
// mechanism of their own (D0).
//
// Field-set and form ids are frozen identities; keys and section keys are
// stable; `accepts` may widen (contract-surface rows, §5).

import { defineAdminForm, defineFieldSet } from './admin-forms.js';
import { opportunityValueModeSchema } from './crm.js';

/** What every field may be relabelled, explained and moved with. */
const LABELLED = ['label', 'help', 'position'] as const;

/**
 * The presentation kinds of an optional field the screens edit. `default` is
 * left out: a default fills the create form, and a field the automatic
 * creation leaves empty is the operator's choice there.
 */
const OPTIONAL_PRESENTATION = ['label', 'help', 'placeholder', 'position', 'hidden', 'readOnly', 'visibleWhen', 'behaviour'] as const;

/**
 * The opportunity field set (owner: `crm`).
 *
 * A server-enforced kind (`validation`, `requiredWhen`, `writePermission`) is
 * invited only on a field **every** bus writer of it projects
 * (`contracts/field-rules.md` §2, I-5). The writers are `crm.opportunity.create`
 * — the admin create, `opportunityCommandPort.create` and the automatic
 * creation for a placed document — and `crm.opportunity.update` — the admin
 * `PATCH`, every inline edit of the Opportunity screen, `opportunityCommandPort.update`
 * and its `setCustomFieldValues`.
 *
 * - `organizationId` is also written by the organization merge
 *   (`crm.opportunity.merge_reassign`), `assignedAdminUserId` by
 *   `crm.opportunity.assign` and `tagIds` by `crm.opportunity.tag_set`; none of
 *   them is registered, so the three stay presentation only. Registering them
 *   as rule-check-only writers (D-300.27) is the route when a case asks.
 * - The automatic creation for a placed Order or Quote Request runs under a
 *   system actor and sets the title, the currency, the Sales Channel, the
 *   assignee and `valueMode: 'computed'`, and nothing else. A tightened
 *   `required` (or a `requiredWhen`) on a field it leaves empty would refuse
 *   the Opportunity a placed document is owed — a Quote Request's has no
 *   Sales Channel either — so the contact person, the Sales Channel, the
 *   description, the expected close date and the manual value invite
 *   `writePermission` only — never asked of a system actor (FR-043) — and
 *   `valueMode` declares `'computed'` as a system value
 *   (`rule-excludes-system-value`, D-300.31).
 * - `title` invites `validation`: the automatic creation's derived title
 *   (`<document number> — <organization name>`) is held to it, as
 *   provisioning's derived name is (D-300.31).
 * - `currency` is fixed on create and never edited; it invites presentation
 *   kinds only.
 */
export const OPPORTUNITY_FIELD_SET = defineFieldSet({
  id: 'opportunity',
  ownerModuleId: 'crm',
  fields: [
    {
      key: 'title',
      type: 'string',
      required: true,
      bounds: { minLength: 1, maxLength: 200 },
      accepts: ['label', 'help', 'placeholder', 'position', 'behaviour', 'validation', 'writePermission'],
    },
    {
      key: 'organizationId',
      type: 'reference',
      references: 'organization',
      required: true,
      accepts: ['label', 'help', 'placeholder', 'position'],
    },
    { key: 'currency', type: 'string', required: true, accepts: LABELLED },
    {
      key: 'customerAccountId',
      type: 'reference',
      references: 'customer_account',
      required: false,
      accepts: [...OPTIONAL_PRESENTATION, 'writePermission'],
    },
    {
      key: 'salesChannelId',
      type: 'reference',
      references: 'sales_channel',
      required: false,
      accepts: [...OPTIONAL_PRESENTATION, 'writePermission'],
    },
    {
      key: 'assignedAdminUserId',
      type: 'reference',
      references: 'admin_user',
      required: false,
      accepts: ['label', 'help', 'placeholder', 'position', 'hidden', 'readOnly', 'visibleWhen'],
    },
    {
      key: 'valueMode',
      type: 'enum',
      options: opportunityValueModeSchema.options,
      required: false,
      accepts: [...LABELLED, 'validation', 'writePermission'],
      // The automatic creation computes the value from the document it is
      // created for, so no deployment rule may exclude `computed`.
      systemValues: ['computed'],
    },
    {
      key: 'manualValue',
      type: 'decimal',
      required: false,
      accepts: [...OPTIONAL_PRESENTATION, 'writePermission'],
    },
    {
      key: 'expectedCloseDate',
      type: 'date',
      required: false,
      accepts: [...OPTIONAL_PRESENTATION, 'writePermission'],
    },
    {
      key: 'description',
      type: 'string',
      required: false,
      bounds: { maxLength: 20_000 },
      accepts: [...OPTIONAL_PRESENTATION, 'writePermission'],
    },
    {
      key: 'tagIds',
      type: 'reference[]',
      references: 'crm_tag',
      required: false,
      accepts: ['label', 'help', 'placeholder', 'position', 'hidden', 'readOnly', 'visibleWhen'],
    },
  ],
});

/**
 * The two admin forms `crm` renders: *New opportunity*, and the fields the
 * Opportunity screen edits in place (`specs/158-crm-opportunity-inline-editing/`).
 *
 * The edit form's sections are where the screen shows its facts: the value and
 * the deadline, the contact person and the assignee, the Sales Channel, the
 * tags (the sidebar's groups, around its read-only facts), and the description
 * (the Overview tab). The title is the page header's, and is not laid out.
 */
export const OPPORTUNITY_FORMS = {
  create: defineAdminForm({
    id: 'opportunity.create',
    fieldSet: 'opportunity',
    mode: 'create',
    sections: [
      { key: 'title', keys: ['title'] },
      {
        key: 'details',
        keys: [
          'organizationId',
          'customerAccountId',
          'salesChannelId',
          'assignedAdminUserId',
          'tagIds',
          'expectedCloseDate',
          'manualValue',
          'currency',
        ],
      },
      { key: 'description', keys: ['description'] },
    ],
  }),
  edit: defineAdminForm({
    id: 'opportunity.edit',
    fieldSet: 'opportunity',
    mode: 'edit',
    sections: [
      { key: 'valueAndDeadline', keys: ['manualValue', 'expectedCloseDate'] },
      { key: 'customer', keys: ['customerAccountId', 'assignedAdminUserId'] },
      { key: 'channel', keys: ['salesChannelId'] },
      { key: 'tags', keys: ['tagIds'] },
      { key: 'description', keys: ['description'] },
    ],
  }),
} as const;
