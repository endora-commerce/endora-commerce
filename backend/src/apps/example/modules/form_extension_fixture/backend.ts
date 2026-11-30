import type { EntityManager } from '@mikro-orm/postgresql';
import { ORGANIZATION_HOOKABLE_ACTIONS } from '@endora-commerce/contracts';
import type { BeforeCommitHook, CommandBus } from '@endora-commerce/platform/commands';
import { fieldSlotHook, type ModuleContext, type RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { z } from 'zod';

import { FormExtensionFixtureProfile } from './entities/form-extension-fixture-profile.entity.js';
import { ProfileSliceSchema, checkDispatchProjection, writeProfile } from './hooks/profile.js';
import { FORM_EXTENSION_FIXTURE_HOST, FORM_EXTENSION_FIXTURE_PROFILES_ROUTE } from './manifest.js';
import { FORM_EXTENSION_FIXTURE_MERGE_KEY, formExtensionFixtureMergeParticipant } from './merge.js';

/**
 * Every entity this module owns — what the platform's ORM configuration
 * registers for it (`specs/190-overlay-full-modules/contracts/overlay-schema-discovery.md` §1).
 */
export const entities = [FormExtensionFixtureProfile];

/** What the admin form reads back under `?extensions=form_extension_fixture`. */
const ProfileReadSchema = z.object({
  customerNumber: z.string().nullable(),
  dispatchPolicy: z.string().nullable(),
});

interface FormExtensionFixtureCradle {
  readonly requireAdmin: RequireAdminFactory;
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
}

/**
 * The fixture's composition (`specs/193-admin-form-extensions/` WP-G, T075).
 * Its manifest carries the overrides; this carries the server half of its
 * slot fields and of the replacement pattern:
 *
 *  1. `ctx.commandHooks` — the projection check on `organization.admin_patch`
 *     (`hooks/profile.ts`), registered first so a refusal costs nothing; then
 *     the slot fields' `fieldSlotHook` handler on `organization.create` and
 *     `organization.admin_patch`, the two writers of the organization forms the
 *     slots sit on. All against the refs `organizations` publishes, so nothing
 *     of `organizations` is imported;
 *  2. `ctx.entityExtensionLoaders` — the read behind the admin form's
 *     `?extensions=form_extension_fixture`, opted into admin reads (D-300.1);
 *  3. `ctx.merge.participate` — what an Organization merge does with the
 *     loser's profile (`merge.ts`);
 *  4. `ctx.routes` — one gated count of the profiles, the API surface its
 *     off-state test proves absent while it is off.
 */
export function registerModule(ctx: ModuleContext): void {
  const cradle = (): FormExtensionFixtureCradle => ctx.cradle<FormExtensionFixtureCradle>();

  // `fieldSlotHook` builds the slot's handler — the `{}` check at registration,
  // the slice's validation, the write, the `writePermission` question and the
  // audit note — and that one handler serves both writers. The entries are
  // written out as literals because the divergence walk reads each hook's
  // action and id off a literal entry, and has no reading of the helper's
  // returned array (`check:divergence`, `computed-subject`).
  const profileSlot = fieldSlotHook({
    id: 'organization-profile',
    on: [ORGANIZATION_HOOKABLE_ACTIONS.create],
    schema: ProfileSliceSchema,
    write: writeProfile,
  })[0]!.handler as BeforeCommitHook<unknown>;

  ctx.commandHooks([
    {
      id: 'dispatch-projection',
      on: ORGANIZATION_HOOKABLE_ACTIONS.adminPatch,
      phase: 'beforeCommit',
      handler: checkDispatchProjection,
    },
    { id: 'organization-profile-create', on: ORGANIZATION_HOOKABLE_ACTIONS.create, phase: 'beforeCommit', handler: profileSlot },
    {
      id: 'organization-profile-admin-patch',
      on: ORGANIZATION_HOOKABLE_ACTIONS.adminPatch,
      phase: 'beforeCommit',
      handler: profileSlot,
    },
  ]);

  ctx.entityExtensionLoaders([
    {
      host: FORM_EXTENSION_FIXTURE_HOST,
      schema: ProfileReadSchema,
      adminReads: true,
      load: async (ids, { em }) => {
        const rows = await em.find(FormExtensionFixtureProfile, { organizationId: { $in: [...ids] } });
        // A null column can hydrate as an absent property; the wire says `null`.
        return new Map(
          rows.map((row) => [row.organizationId, { customerNumber: row.customerNumber ?? null, dispatchPolicy: row.dispatchPolicy ?? null }]),
        );
      },
    },
  ]);

  ctx.merge.participate(
    'organization',
    FORM_EXTENSION_FIXTURE_MERGE_KEY,
    formExtensionFixtureMergeParticipant({
      emFactory: () => cradle().emFactory().fork({ clear: true }),
      commandBus: () => cradle().commandBus,
    }),
  );

  ctx.routes(async (app) => {
    app.get(
      FORM_EXTENSION_FIXTURE_PROFILES_ROUTE,
      // The Organization admin reads' own code: a profile is part of an Organization.
      { preHandler: cradle().requireAdmin('customers:read') },
      async () => ({ profiles: await cradle().emFactory().count(FormExtensionFixtureProfile, {}) }),
    );
  });
}
