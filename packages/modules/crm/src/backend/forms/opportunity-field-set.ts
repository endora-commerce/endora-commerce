import {
  OPPORTUNITY_FIELD_SET,
  OPPORTUNITY_HOOKABLE_ACTIONS,
  type FieldKeyOf,
  type OpportunityHookData,
} from '@endora-commerce/contracts';
import type { FieldSetRegistration } from '@endora-commerce/platform/kernel';

/**
 * The writers of the opportunity field set (`specs/193-admin-form-extensions/`
 * WP-E4, FR-041, FR-081; `contracts/field-rules.md` §2) — every Command that
 * changes a field of `OPPORTUNITY_FIELD_SET` that invites a server-enforced
 * kind, with a pure projection from its hook data to the field values. The
 * platform's field-rule check runs first in each writer's `beforeCommit`
 * phase over that projection, so a deployment's tightened rule binds the admin
 * form, every inline edit of the Opportunity screen, the admin API, the
 * integration port and the automatic creation alike.
 *
 * Two actions write those fields, and both are declared hookable (WP-H2):
 *
 * - `crm.opportunity.create` — the admin create, `opportunityCommandPort.create`
 *   and the automatic creation for a placed Order or Quote Request;
 * - `crm.opportunity.update` — the admin `PATCH`, `opportunityCommandPort.update`
 *   and its `setCustomFieldValues`, which changes no field of the set.
 *
 * What else writes the Opportunity, and why it is not a writer here, is held
 * by `opportunity-writer-completeness.test.ts`, derived from this module's
 * sources (D-300.49): the assignment, the tag set and the organization merge
 * write fields that invite presentation kinds only; the transition, the value
 * recalculation and the rest write no field of the set.
 *
 * `writes` lists only what the projection returns (I-5). `tagIds` is not
 * projected — the hook data names a tag change (`tags`) but carries no ids —
 * and invites presentation kinds only.
 */

/** The keys of the opportunity field set. */
type OpportunityFieldKey = FieldKeyOf<typeof OPPORTUNITY_FIELD_SET>;

/** The field values an Opportunity's hook data holds, keyed as the field set is. */
function valuesOf(data: OpportunityHookData): Record<string, unknown> {
  const { opportunity } = data;
  return {
    title: opportunity.title,
    organizationId: opportunity.organizationId,
    currency: opportunity.currency,
    customerAccountId: opportunity.customerAccountId,
    salesChannelId: opportunity.salesChannelId,
    assignedAdminUserId: opportunity.assignedAdminUserId,
    valueMode: opportunity.valueMode,
    manualValue: data.manualValue,
    expectedCloseDate: data.expectedCloseDate,
    description: data.description,
  };
}

/** Only the keys `writes` names: a writer projects nothing it does not list. */
function pick(values: Readonly<Record<string, unknown>>, writes: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(writes.map((key) => [key, values[key]]));
}

const CREATE_WRITES = [
  'title',
  'organizationId',
  'currency',
  'customerAccountId',
  'salesChannelId',
  'assignedAdminUserId',
  'valueMode',
  'manualValue',
  'expectedCloseDate',
  'description',
] as const satisfies readonly OpportunityFieldKey[];

/** An edit never changes the Organization or the currency (`UpdateOpportunityRequestSchema`). */
const UPDATE_WRITES = [
  'title',
  'customerAccountId',
  'salesChannelId',
  'assignedAdminUserId',
  'valueMode',
  'manualValue',
  'expectedCloseDate',
  'description',
] as const satisfies readonly OpportunityFieldKey[];

/** The value mode a create stores when the request names none (`OpportunityService.create`). */
const DEFAULT_VALUE_MODE = 'manual';

/**
 * What a create names as the actor's change — what `writePermission` is asked
 * of: every key it set to a non-empty value, except a `valueMode` left at its
 * default, which every create stores (the D-300.31 pattern: a value the write
 * fixed, not one the actor chose). Validation still holds every written key on
 * a create, whatever `changed` says.
 */
function createChanged(after: Readonly<Record<string, unknown>>): string[] {
  return CREATE_WRITES.filter((key) => {
    const value = after[key];
    if (value === null || value === undefined || value === '') return false;
    return !(key === 'valueMode' && value === DEFAULT_VALUE_MODE);
  });
}

/** What `registerModule` hands `ctx.fieldSets`. */
export const opportunityFieldSetRegistration: FieldSetRegistration = {
  set: OPPORTUNITY_FIELD_SET,
  writers: [
    {
      // A create holds every key it writes; `changed` (what `writePermission`
      // is asked of) is what the create set, a defaulted value mode excepted.
      // The automatic creation runs under the system actor, of whom no
      // permission is asked (FR-043), and its derived title is no actor's
      // change (D-300.60).
      on: OPPORTUNITY_HOOKABLE_ACTIONS.create,
      mode: 'create',
      writes: CREATE_WRITES,
      project: (data) => {
        const after = pick(valuesOf(data as OpportunityHookData), CREATE_WRITES);
        return { after, changed: createChanged(after) };
      },
    },
    {
      // The hook data names what the edit changed (`changedFields`); a name
      // outside the set (`statusCode`, `tags`) is not a field of it.
      on: OPPORTUNITY_HOOKABLE_ACTIONS.update,
      mode: 'update',
      writes: UPDATE_WRITES,
      project: (data) => {
        const hook = data as OpportunityHookData;
        return {
          after: pick(valuesOf(hook), UPDATE_WRITES),
          changed: hook.changedFields.filter((field) => (UPDATE_WRITES as readonly string[]).includes(field)),
        };
      },
    },
  ],
};
