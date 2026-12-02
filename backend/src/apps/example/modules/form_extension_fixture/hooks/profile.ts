import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrganizationRecord } from '@endora-commerce/contracts';
import type { CommandHookContext } from '@endora-commerce/platform/commands';
import { z } from 'zod';

import { FormExtensionFixtureProfile } from '../entities/form-extension-fixture-profile.entity.js';
import { DISPATCH_POLICIES, type DispatchPolicy } from '../manifest.js';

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
 * The stored dispatch policy, the projection's `current` (`contracts/field-slots.md`
 * §4.1, issue #2080): the platform reads it, on the Organization Command's own
 * transaction, when a write sets core's `fulfilmentStrategy` without a policy,
 * and refuses the write with this module's code when the core value disagrees
 * with the policy's projection. `null` when the Organization has no policy,
 * which constrains nothing.
 */
export async function storedDispatchPolicy(ctx: CommandHookContext<unknown>): Promise<DispatchPolicy | null> {
  const organizationId = (ctx.data as OrganizationHookData).organization.id;
  return ((await storedProfile(ctx.em, organizationId))?.dispatchPolicy as DispatchPolicy | null | undefined) ?? null;
}
