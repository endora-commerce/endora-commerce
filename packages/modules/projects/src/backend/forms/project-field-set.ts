import { PROJECT_FIELD_SET, PROJECT_HOOKABLE_ACTIONS } from '@endora-commerce/contracts';
import type { FieldSetRegistration } from '@endora-commerce/platform/kernel';

/**
 * The writers of the project field set (`specs/193-admin-form-extensions/`
 * WP-E2, FR-041, FR-081, D-300.64; `contracts/field-rules.md` §2) — the two
 * hookable Commands the admin routes hand `extensions` to (D-300.66): the
 * create (`POST`) and the edit (`PATCH`, the first of its Commands). A slot
 * module's hook rides on each and receives its slice inside the one
 * transaction.
 *
 * `projects.project.custom_fields_update` is not one: no route hands it
 * `extensions`, so a slot hook listing it would never receive a slice. It
 * writes the custom-field bag, which is not a field of the set.
 *
 * Each writes nothing the field-rule check could hold (`writes: []`): a
 * Project's hook data carries ids, codes and field names only, never a value
 * (`project-hooks.ts`), so no writer can project the title, the description
 * or the value, and `PROJECT_FIELD_SET` invites presentation kinds only (I-5,
 * D-300.64; nothing asks for more, Principle IV). Widening a field is
 * D-300.26's route when a case asks: values in the hook data of every bus
 * writer of it — the merge included — then `writes` here and `accepts` there.
 *
 * What else writes the Project, and why it is not a writer here, is held by
 * `project-writer-completeness.test.ts`, derived from this module's sources
 * (D-300.49).
 */
export const projectFieldSetRegistration: FieldSetRegistration = {
  set: PROJECT_FIELD_SET,
  writers: [
    {
      on: PROJECT_HOOKABLE_ACTIONS.create,
      mode: 'create',
      writes: [],
      project: () => ({ before: null, after: {} }),
    },
    {
      // The admin `PATCH` and `projectCommandPort.update`: title, description,
      // value and start date, named in `changedFields`; `[]` on a PATCH that
      // carries only `extensions` (D-300.65).
      on: PROJECT_HOOKABLE_ACTIONS.update,
      mode: 'update',
      writes: [],
      project: () => ({ after: {}, changed: [] }),
    },
  ],
};
