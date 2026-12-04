import { defineModuleManifest, defineModuleSettingsManifest } from '@endora-commerce/contracts';

/**
 * Example deployment — the overlay module that owns a table
 * (`specs/190-overlay-full-modules/` US1, FR-030 – FR-040, #1850).
 *
 * D-297 made an overlay module a full module: it may own entities and
 * migrations, read at runtime from the deployment root exactly as an installed
 * package's are, and run under the same foreign-schema guard with no deployment
 * exemption. This is the smallest module that exercises all of it in this
 * repository — one organization-scoped entity, one migration — so the platform
 * half (`overlay/overlay-schema.ts`, the merge in `db/configured-*.ts`) and the
 * test harness's per-deployment template (FR-039) have a real subject, and
 * `backend/test/integration/overlay/overlay-table.test.ts` reads its rows across
 * two organizations.
 *
 * **It is not a capability.** It serves one gated admin read over its own
 * table — the API surface its off-state test proves absent while it is off
 * (FR-046, `test/integration/overlay/overlay-notes-fixture-off-state.test.ts`)
 * — and one admin screen over that read, `admin/index.tsx`, so an overlay admin
 * layer is registered, built, type-checked, scanned and palette-covered in this
 * repository (FR-080 – FR-086, #1855). Its one column on `organizations`
 * (`columns.ts`) is served on the organizations admin reads under
 * `?extensions=overlay_notes_fixture`, and only to an administrator holding the
 * same `overlay_notes_fixture:read` (issue #2112). It has no storefront surface; a shop would never
 * compose it, and `example` is the reference deployment, composed nowhere a
 * real shop runs (OR-12). The reference overlay a client reads is
 * `example_erp_keys` (US8, #1856).
 */
export const OVERLAY_NOTES_FIXTURE_SETTING_CODES = {
  ACTIVATION: 'overlay_notes_fixture.enabled',
} as const;

const settings = defineModuleSettingsManifest({
  moduleCode: 'overlay_notes_fixture',
  groups: [{ code: 'overlay_notes_fixture', name: 'Overlay notes fixture' }],
  settings: [
    {
      code: OVERLAY_NOTES_FIXTURE_SETTING_CODES.ACTIVATION,
      name: 'Overlay notes fixture enabled',
      description:
        'Switches this example-deployment fixture on or off. It owns one table so that an overlay module with schema is composed, migrated and tested in this repository; switching it off takes its route and its permission away and drops nothing, and switching it back on restores it as it was.',
      groupCode: 'overlay_notes_fixture',
      valueType: 'boolean',
      defaultValue: true,
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'overlay_notes_fixture',
  name: 'Overlay notes fixture',
  description:
    'Example-deployment fixture: an overlay module that owns one organization-scoped table, read at runtime like an installed package.',
  version: '1.0.0',
  // The table's foreign key is to `organizations`, so the edge is declared, as a
  // package's would be: it orders this module's migration after the one that
  // creates the table it references. `settings` carries the activation control,
  // and `auth` owns the `requireAdmin` its route resolves.
  dependencies: ['auth', 'organizations', 'settings'],
  activation: { settingCode: OVERLAY_NOTES_FIXTURE_SETTING_CODES.ACTIVATION, default: true },
  settings,
  i18n: { bundlesDir: 'i18n' },
  // Principle XVI: the admin screen `admin/index.tsx` mounts is reachable from
  // the palette. Its API is the notes read, not `/api/v1/admin` + the route.
  actions: [
    {
      id: 'open-overlay-notes-fixture',
      labelKey: 'actions.openOverlayNotesFixture.label',
      descriptionKey: 'actions.openOverlayNotesFixture.description',
      icon: 'FileText',
      targetRoute: '/overlay-notes-fixture',
      entryApiRoute: '/api/v1/admin/overlay-notes-fixture/notes',
      requiredPermission: 'overlay_notes_fixture:read',
      keywords: ['overlay', 'notes', 'fixture'],
      weight: 900,
    },
  ],
  permissions: [
    {
      code: 'overlay_notes_fixture:read',
      module: 'overlay_notes_fixture',
      label: 'Read the overlay notes fixture',
    },
  ],
  // `specs/192-organization-merge/` FR-045 — its notes name an Organization, so
  // an Organization merge re-points the loser's to the survivor, as a package's
  // would: an overlay module's reference is held to the same coverage check.
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'notes',
        phase: 'records',
        references: [{ entity: 'OverlayFixtureNote', property: 'organizationId', disposition: 're_point' }],
      },
    ],
  },
});
