// The project field set and its admin form — `specs/193-admin-form-extensions/`
// WP-E2 (FR-001, FR-080; `contracts/form-field-declaration.md` §4).
//
// The keys are the admin write contract's, field by field:
// `AdminCreateProjectBodySchema` and `UpdateProjectBodySchema`, which
// `projects`' tests hold this declaration to (`expectFieldSetMatchesSchemas`).
// The Stages and the Members are lists of records with routes of their own,
// not fields; custom-field values are operator-defined fields, a mechanism of
// their own (D0).
//
// Field-set and form ids are frozen identities; keys and section keys are
// stable; `accepts` may widen (contract-surface rows, §5).

import { defineAdminForm, defineFieldSet } from './admin-forms.js';
import { PROJECT_DESCRIPTION_MAX, PROJECT_TITLE_MAX, projectVisibilitySchema } from './projects.js';

/** What every field of the set may be relabelled, explained and moved with. */
const LABELLED = ['label', 'help', 'position'] as const;

/**
 * The project field set (owner: `projects`; `specs/193-admin-form-extensions/`
 * D-300.64, research R-31.1).
 *
 * **Presentation kinds only.** No field invites a server-enforced kind
 * (`validation`, `requiredWhen`, `writePermission`; `contracts/field-rules.md`
 * §2, I-5): the field-rule check holds a writer to what its hook data
 * projects, and a Project's hook data carries ids, codes and field names
 * only, never a value (`project-hooks.ts`). Widening a field is D-300.26's
 * route when a case asks: values in the hook data of every bus writer of it,
 * the merge included, then `accepts` here.
 *
 * - `organizationIds` is a key the create must name, but `[]` — an internal
 *   Project — is a value, so it is not required (D-300.40).
 * - `value` is a composite (an amount and its currency, or nothing).
 * - `viewerIds` is edited inside the visibility control: a key, on no form,
 *   that invites nothing.
 *
 * The Stages and the Members are collection editors with Commands of their
 * own, and custom-field values are operator-defined fields (D0): none is a key.
 */
export const PROJECT_FIELD_SET = defineFieldSet({
  id: 'project',
  ownerModuleId: 'projects',
  fields: [
    {
      key: 'templateId',
      type: 'reference',
      references: 'project_template',
      required: false,
      accepts: ['label', 'help', 'placeholder', 'position'],
    },
    {
      key: 'title',
      type: 'string',
      required: true,
      bounds: { minLength: 1, maxLength: PROJECT_TITLE_MAX },
      accepts: ['label', 'help', 'placeholder', 'position'],
    },
    { key: 'organizationIds', type: 'reference[]', references: 'organization', required: false, accepts: LABELLED },
    { key: 'value', type: 'composite', required: false, accepts: LABELLED },
    { key: 'startOn', type: 'date', required: false, accepts: LABELLED },
    { key: 'description', type: 'string', required: false, bounds: { maxLength: PROJECT_DESCRIPTION_MAX }, accepts: LABELLED },
    { key: 'visibility', type: 'enum', options: projectVisibilitySchema.options, required: false, accepts: LABELLED },
    { key: 'viewerIds', type: 'reference[]', references: 'admin_user', required: false, accepts: [] },
  ],
});

/**
 * The admin forms `projects` renders.
 *
 * - `create` — *New project*, in the page's order: `details` (the first card,
 *   the Template first) and `visibility` (the visibility card). The Stages and
 *   the Members cards are the page's own, outside the declared sections.
 * - `edit` — the Project page's *Overview* facts, in the order the tab shows
 *   them: one section, `overview` (D-300.64). Each fact is saved on its own,
 *   in place, and a slot field is edited like a fact (`field-slots.md` §3.1,
 *   D-300.67). `title` and `value` are set on create only; the Members are
 *   the tab's own, outside the declared section.
 */
export const PROJECT_FORMS = {
  create: defineAdminForm({
    id: 'project.create',
    fieldSet: 'project',
    mode: 'create',
    sections: [
      { key: 'details', keys: ['templateId', 'title', 'organizationIds', 'value', 'startOn', 'description'] },
      { key: 'visibility', keys: ['visibility'] },
    ],
  }),
  edit: defineAdminForm({
    id: 'project.edit',
    fieldSet: 'project',
    mode: 'edit',
    sections: [{ key: 'overview', keys: ['description', 'startOn', 'visibility'] }],
  }),
} as const;
