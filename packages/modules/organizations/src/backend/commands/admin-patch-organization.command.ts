import type { z } from 'zod';
import {
  ERROR_CODES,
  ORGANIZATION_FIELD_SET,
  adminPatchOrganizationRequestSchema,
  definedOrderWithoutWarehouses,
  type OrganizationUpdateHookData,
  type OrganizationUpdateOutbox,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { clearTaxIdRetry } from '../registry-lookup/retry-schedule.js';
import type { Organization } from '../entities/organization.entity.js';
import { organizationPatchAuditState, organizationPatchBaseline } from '../services/organization-audit-state.js';
import { organizationValues, recordOrganizationValueChange } from '../services/organization-value-store.js';
import { toOrganizationRecord } from '../services/organization-details-port.js';
import {
  applyCustomFieldMerge,
  lockLiveOrganization,
  type OrganizationCustomFieldMerge,
} from './set-custom-field-values.command.js';

/**
 * The plain columns the admin PATCH may set; the bag and the version token travel separately.
 * `status` is not one of them (issue #1468): the contract refuses it, and moderation
 * (`OrganizationModerationService`) is its one writer.
 */
export type AdminOrganizationPatch = Omit<
  z.infer<typeof adminPatchOrganizationRequestSchema>,
  'customFieldValues' | 'expectedUpdatedAt' | 'status' | 'extensions'
>;

/**
 * `organization.admin_patch` — the operator's edit of an Organization
 * (`PATCH /api/v1/admin/organizations/:id`) as **one** Command (Principle XIII).
 *
 * It used to mutate the entity on the request's `em`, flush, and record the
 * audit row afterwards, outside the write. Now the version check, the column
 * changes and the custom-field merge run on the bus's one transaction, and the
 * entry commits with them or not at all.
 *
 * **The entry names, it does not quote** (`specs/conventions/audit-state.md`,
 * D-288, issue #470 ruling O-2): the status, VAT and fulfilment-strategy codes
 * before and after (the status as context only — since issue #1468 the PATCH
 * never changes it, so `changedFields` cannot name it), and the sorted names of the columns (`changedFields`) and
 * custom fields (`changedCustomFields`) whose value differs — never the name,
 * the order e-mails or a custom-field value ({@link organizationPatchAuditState}).
 * The values are a row of the module's own store, which the entry points at
 * (issue #1031), read before the write under the row's lock.
 *
 * **The custom-field step is the port's.** It runs through
 * {@link applyCustomFieldMerge}, the step `organization.set_custom_field_values`
 * (`organizationCommandPort.setCustomFieldValues`) runs, rather than as a child Command:
 * a child records its own entry, and a PATCH that changes a name and a value
 * would then leave two entries where an operator has always seen one.
 *
 * `assertCurrent` is the route's optimistic check on `expectedUpdatedAt`,
 * asked here so it reads the row the transaction writes. `mergeCustomFieldValues`
 * is absent when the request carries no values (or `custom_fields` is not
 * wired); when present it validates inside, and its refusal rolls back the
 * whole PATCH — the other columns included.
 */
/** The keys of the organization field set: what `fieldInput.sent()` may answer. */
const FIELD_SET_KEYS: ReadonlySet<string> = new Set(ORGANIZATION_FIELD_SET.fields.map((field) => field.key));

/**
 * `fieldInput.derive`'s parse (`specs/193-admin-form-extensions/` issue #2080,
 * D-300.73): each derived value is held to the schema the admin PATCH holds
 * its key to, so a slot projection can write nothing an API caller could not.
 * A key the PATCH does not carry, or a value its schema refuses, throws.
 */
function parseDerived(key: string, value: unknown): unknown {
  const schema = (adminPatchOrganizationRequestSchema.shape as Readonly<Record<string, z.ZodType>>)[key];
  if (schema === undefined || !FIELD_SET_KEYS.has(key)) {
    throw new Error(`[organizations] organization.admin_patch cannot take a derived '${key}': the admin PATCH does not write it.`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`[organizations] organization.admin_patch refuses the derived '${key}': ${parsed.error.issues.map((issue) => issue.message).join('; ')}`);
  }
  return parsed.data;
}

export function makeAdminPatchOrganizationCommand(input: {
  organizationId: string;
  changes: AdminOrganizationPatch;
  assertCurrent: (org: Organization) => void;
  mergeCustomFieldValues?: OrganizationCustomFieldMerge | undefined;
  /** Extension input for the hook modules on this action, keyed by module id (176 FR-018). */
  extensions?: Readonly<Record<string, unknown>> | undefined;
}): Command<Organization> {
  // The names the audit state computes, kept for the hook data: a hook is
  // handed what changed exactly as the entry will name it.
  let changed: { changedFields: string[]; changedCustomFields: string[] } = { changedFields: [], changedCustomFields: [] };
  // The patch `run` applies: the caller's, plus any value a slot projection
  // derived into it before `capture` (issue #2080). A copy, so the caller's
  // object is never written to.
  const changes: Record<string, unknown> = { ...input.changes };
  return {
    action: 'organization.admin_patch',
    objectType: 'organization',
    objectId: input.organizationId,
    // Hookable (176 FR-024, `ORGANIZATION_HOOKABLE_ACTIONS.adminPatch`).
    ...(input.extensions ? { extensions: input.extensions } : {}),
    hookData: (org): OrganizationUpdateHookData => ({ organization: toOrganizationRecord(org), ...changed }),
    outboxData: (org): OrganizationUpdateOutbox => ({ organizationId: org.id, ...changed }),
    // `organization.admin_patch` registers `derivedInput` (`hookable-writers.md`
    // §4 item 6): a slot projection's value enters the patch as if sent.
    fieldInput: {
      sent: () => Object.fromEntries(Object.entries(changes).filter(([key, value]) => value !== undefined && FIELD_SET_KEYS.has(key))),
      derive: (values) => {
        // command-coverage-ignore: merges a derived value into this Command's own input, before its
        // `run`; the write and its one audit entry are `organization.admin_patch`'s.
        const parsed = Object.entries(values).map(([key, value]) => [key, parseDerived(key, value)] as const);
        for (const [key, value] of parsed) changes[key] = value;
      },
    },
    run: async ({ em }) => {
      const org = await lockLiveOrganization(em, input.organizationId);
      input.assertCurrent(org);
      const baseline = organizationPatchBaseline(org);
      const valuesBefore = organizationValues(org);
      const patch = changes as AdminOrganizationPatch;
      const lackedWarehouses = definedOrderWithoutWarehouses(org.fulfilmentStrategy, org.fulfilmentStrategyWarehouseOrder);
      if (patch.name !== undefined) org.name = patch.name;
      if (patch.vatStatus !== undefined) org.vatStatus = patch.vatStatus;
      if (patch.orderConfirmationEmails !== undefined) org.orderConfirmationEmails = patch.orderConfirmationEmails;
      if (patch.fulfilmentStrategy !== undefined) org.fulfilmentStrategy = patch.fulfilmentStrategy;
      if (patch.fulfilmentStrategyWarehouseOrder !== undefined) {
        org.fulfilmentStrategyWarehouseOrder = patch.fulfilmentStrategyWarehouseOrder;
      }
      // Issue #3920 — one stored without its list before stays, so that the rest can still be saved.
      if (!lackedWarehouses && definedOrderWithoutWarehouses(org.fulfilmentStrategy, org.fulfilmentStrategyWarehouseOrder)) {
        throw new HttpError(
          422,
          ERROR_CODES.FULFILMENT_WAREHOUSE_ORDER_REQUIRED,
          'The strategy defined_order needs at least one warehouse in its list.',
          [{ path: 'fulfilmentStrategy' }],
        );
      }
      if (input.mergeCustomFieldValues) await applyCustomFieldMerge(org, input.mergeCustomFieldValues);
      const stored = await recordOrganizationValueChange(em, org.id, valuesBefore, organizationValues(org));
      const state = organizationPatchAuditState(baseline, org);
      changed = {
        changedFields: state.after['changedFields'] as string[],
        changedCustomFields: state.after['changedCustomFields'] as string[],
      };
      // Issue #1878 — an operator took the Organization over: no late registry answer follows.
      if (changed.changedFields.length + changed.changedCustomFields.length > 0) clearTaxIdRetry(org);
      await em.flush();
      return { result: org, before: state.before, after: { ...state.after, ...stored } };
    },
  };
}
