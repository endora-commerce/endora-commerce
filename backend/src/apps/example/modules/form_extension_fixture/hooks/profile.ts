import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrganizationRecord, OrganizationUpdateHookData } from '@endora-commerce/contracts';
import { CommandHookRefusal, type CommandHookContext } from '@endora-commerce/platform/commands';
import { z } from 'zod';

import { FormExtensionFixtureProfile } from '../entities/form-extension-fixture-profile.entity.js';
import {
  DISPATCH_POLICIES,
  DISPATCH_POLICY_PROJECTION,
  FORM_EXTENSION_FIXTURE_ERROR_CODES,
  type DispatchPolicy,
} from '../manifest.js';

/** An ERP customer number: 1 – 20 capital letters, digits and hyphens, starting with a letter. */
export const CUSTOMER_NUMBER_PATTERN = /^[A-Z][A-Z0-9-]{0,19}$/u;

/**
 * The slice the slot fields send as `extensions.form_extension_fixture`
 * (`contracts/field-slots.md` §4). Every key is optional and nullable: a slot
 * value is never required (D-300.17), any one-key slice is accepted
 * (D-300.59), and `null` clears a value.
 */
export const ProfileSliceSchema = z.strictObject({
  customerNumber: z
    .string()
    .regex(CUSTOMER_NUMBER_PATTERN, 'A customer number is 1–20 capital letters, digits and hyphens, starting with a letter.')
    .nullable()
    .optional(),
  dispatchPolicy: z.enum(DISPATCH_POLICIES).nullable().optional(),
});
export type ProfileSlice = z.infer<typeof ProfileSliceSchema>;

/** What the slot hooks read off the host's hook data: the Organization written. */
interface OrganizationHookData {
  readonly organization: Pick<OrganizationRecord, 'id'>;
}

const storedProfile = (em: EntityManager, organizationId: string) =>
  em.findOne(FormExtensionFixtureProfile, { organizationId });

/**
 * `fieldSlotHook`'s `write` on `organization.create` and `organization.admin_patch`:
 * the slice merged into the Organization's side row, on the host Command's own
 * transaction, so the row commits with the Organization or not at all. Answers
 * the names of the fields whose value changed, which the platform notes on the
 * Organization's one audit entry — names, never values.
 */
export async function writeProfile(ctx: CommandHookContext<unknown>, slice: ProfileSlice): Promise<readonly string[]> {
  // command-coverage-ignore: a `fieldSlotHook` write, run only inside the host Command
  // (`organization.create` / `organization.admin_patch`) on its `em`; that Command's one
  // audit entry names the changed slot fields.
  const organizationId = (ctx.data as OrganizationHookData).organization.id;
  const existing = await storedProfile(ctx.em, organizationId);
  const next = {
    customerNumber: slice.customerNumber !== undefined ? slice.customerNumber : (existing?.customerNumber ?? null),
    dispatchPolicy: slice.dispatchPolicy !== undefined ? slice.dispatchPolicy : (existing?.dispatchPolicy ?? null),
  };
  const changed = (['customerNumber', 'dispatchPolicy'] as const).filter((key) => next[key] !== (existing?.[key] ?? null));
  // Nothing changed: no row is created, and an existing one is left as it is.
  if (changed.length === 0) return [];
  if (existing === null) ctx.em.persist(ctx.em.create(FormExtensionFixtureProfile, { organizationId, ...next }));
  else Object.assign(existing, next);
  await ctx.em.flush();
  return changed;
}

/**
 * The replacement pattern's projection check (`contracts/field-replacement-pattern.md`
 * §2 step 4), a `beforeCommit` hook on `organization.admin_patch`.
 *
 * Core's `fulfilmentStrategy` holds the projection of the dispatch policy. A
 * write that **sets** the core field must agree with the policy in force — the
 * one the same request hands the slot, or else the stored one — and is refused
 * with this module's own translated code otherwise, before anything commits.
 * So an API caller writing only the core field, or both disagreeing, is told
 * so.
 *
 * A write of the policy alone is not refused, and leaves the core value as it
 * was. The admin form cannot send both: the core field is hidden on the
 * Organization page, and the kit never submits a hidden field, derived or not
 * (`contracts/field-slots.md` §3, D-300.12) — refusing it would leave the
 * slot unsaveable from its own form.
 */
export async function checkDispatchProjection(ctx: CommandHookContext<OrganizationUpdateHookData>): Promise<void> {
  if (!ctx.data.changedFields.includes('fulfilmentStrategy')) return;
  const parsed = ProfileSliceSchema.safeParse(ctx.extension ?? {});
  // A malformed slice is the slot hook's refusal, with its paths; not this one's.
  if (!parsed.success) return;
  const { organization } = ctx.data;
  const incoming = parsed.data.dispatchPolicy;
  const policy =
    incoming !== undefined ? incoming : ((await storedProfile(ctx.em, organization.id))?.dispatchPolicy ?? null);
  if (policy === null) return;
  const expected = DISPATCH_POLICY_PROJECTION[policy as DispatchPolicy];
  if (organization.fulfilmentStrategy === expected) return;
  throw new CommandHookRefusal(
    422,
    FORM_EXTENSION_FIXTURE_ERROR_CODES.PROJECTION_MISMATCH,
    'The fulfilment strategy must match the dispatch policy: change the dispatch policy instead.',
  );
}
