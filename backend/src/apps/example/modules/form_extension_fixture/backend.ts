import type { EntityManager } from '@mikro-orm/postgresql';
import { ORGANIZATION_FIELD_SET, ORGANIZATION_HOOKABLE_ACTIONS } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { fieldSlotHook, type ModuleContext, type RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { z } from 'zod';

import { FormExtensionFixtureProfile } from './entities/form-extension-fixture-profile.entity.js';
import { ProfileSliceSchema, storedDispatchPolicy, writeProfile } from './hooks/profile.js';
import {
  DISPATCH_POLICY_PROJECTION,
  FORM_EXTENSION_FIXTURE_ERROR_CODES,
  FORM_EXTENSION_FIXTURE_HOST,
  FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION,
  FORM_EXTENSION_FIXTURE_PROFILES_ROUTE,
} from './manifest.js';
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
 *  1. `ctx.commandHooks` — the slot fields' `fieldSlotHook` handler on
 *     `organization.create` and `organization.admin_patch`, the two writers of
 *     the organization forms the slots sit on, against the refs `organizations`
 *     publishes, so nothing of `organizations` is imported. It declares the
 *     replacement pattern's projection of the dispatch policy onto core's
 *     `fulfilmentStrategy` (`projects`, issue #2080), which the platform applies
 *     in the Organization's own Command;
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
  // audit note — one entry per writer, ids `organization-profile-<action>`. The
  // divergence walk reads the helper call itself (#2081).
  //
  // `projects` is the replacement pattern's step 4 (`contracts/field-slots.md`
  // §4.1): the platform sets `fulfilmentStrategy` to the projection of the
  // dispatch policy a write carries, before the Organization's `run`, and
  // refuses with this module's code a core value that disagrees with it, or
  // with the stored policy when the write carries none. A cleared policy
  // projects to nothing and constrains nothing. `organization.create` does not
  // write the core field, so a policy sent there is refused at the slot.
  ctx.commandHooks(
    fieldSlotHook({
      id: 'organization-profile',
      on: [ORGANIZATION_HOOKABLE_ACTIONS.create, ORGANIZATION_HOOKABLE_ACTIONS.adminPatch],
      schema: ProfileSliceSchema,
      writePermissions: { customerNumber: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION },
      write: writeProfile,
      projects: {
        fieldSet: ORGANIZATION_FIELD_SET,
        mismatchCode: FORM_EXTENSION_FIXTURE_ERROR_CODES.PROJECTION_MISMATCH,
        entries: [
          {
            key: 'fulfilmentStrategy',
            from: 'dispatchPolicy',
            project: (policy) => (policy === null ? undefined : DISPATCH_POLICY_PROJECTION[policy]),
            current: storedDispatchPolicy,
          },
        ],
        // The writers of `fulfilmentStrategy` outside `on` (owner ruling
        // D-300.80): the projection does not hold them, and the seal refuses it
        // unless each is listed with its reason. The divergence report shows them.
        unprojected: [
          {
            action: 'organization.merge.start',
            reason:
              'A merge fixes the survivor’s fulfilment strategy from the operator’s field choices, while this ' +
              'fixture’s merge participant keeps the survivor’s profile, or takes the loser’s when the survivor ' +
              'has none, so after a merge the two may disagree until the next edit of either.',
          },
          {
            action: 'organization.merge.finalize',
            reason:
              'The merge’s finalisation writes the strategy fixed at its start, in the runner’s system scope, ' +
              'with no slice: the same gap as the merge start, held by the next edit of either.',
          },
        ],
      },
    }),
  );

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
