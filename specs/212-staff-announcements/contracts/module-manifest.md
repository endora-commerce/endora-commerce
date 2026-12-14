# Contract: `staff_announcements` module declaration and wiring

**Package**: `packages/modules/staff_announcements` — `@endora-commerce/mod-staff-announcements`,
`endora: { type: 'module', id: 'staff_announcements' }`. Layout per AGENTS.md § Repo map:
`src/manifest.ts`, `src/backend/` (`index.ts` composition, `entities/`, `commands/`, `services/`,
`routes/`, `domain/`, `cli/`), `src/migrations/`, `src/admin/`, `src/test-support/`, package-root
`i18n/` and `docs/`. Tests beside their subjects (`*.test.ts`); no `test/` directory. Package
scaffolding (package.json exports `.`, `./backend`, `./migrations`, `./admin`, `./test-support`,
`./tailwind.css`, `./package.json`; tsconfig, tsconfig.build, tsconfig.ui*, vitest config,
`tailwind.css`, LICENSE, README, CHANGELOG) is copied from `packages/modules/tasks` and trimmed.

## 1. Manifest (`src/manifest.ts`)

```ts
export const manifest = defineModuleManifest({
  id: 'staff_announcements',
  name: 'Staff announcements',
  description: 'Announcements written in the admin panel to all staff or to roles, delivered to the bell, with read confirmation and a read report.',
  version: '1.0.0',
  dependencies: ['admin_notifications', 'admin_roles', 'admin_users', 'auth', 'settings'],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  settings: {
    moduleCode: 'staff_announcements',
    groups: [{ code: 'staff_announcements', name: 'Staff announcements' }],
    settings: [
      { code: 'staff_announcements.enabled', valueType: 'boolean', defaultValue: true, groupCode: 'staff_announcements', name: 'Staff announcements enabled', description: '…' },
      { code: 'staff_announcements.acknowledgement_required_default', valueType: 'boolean', defaultValue: false, groupCode: 'staff_announcements', name: 'Require acknowledgement by default', description: '…' },
    ],
  },
  activation: { settingCode: 'staff_announcements.enabled', default: true },
  permissions: [
    { code: 'staff_announcements:manage', module: 'staff_announcements', label: 'Manage staff announcements and view their read reports' },
  ],
  errorCodes: [ /* the six STAFF_ANNOUNCEMENT_* codes, contracts/admin-api.md */ ],
  erasureActions: ['staff_announcement.recipient.erase_for_admin_user'],
  actions: [ /* contracts/admin-ui.md §2 */ ],
});

export const cliCommands: ReadonlyArray<ModuleCliCommand<ModuleContext>> = [
  {
    name: 'erase-recipient',
    summary: "Erase one staff member's announcement read records (audited).",
    help: `usage: staff_announcements erase-recipient (--admin-user-id=<uuid> | --email=<address>) [--dry-run]`,
    run: async (context) => (await import('./backend/cli/erase-recipient.js')).eraseRecipient(context),
  },
];
```

Every port the module resolves is in `dependencies` (`check:port-dependencies`):
`adminNotificationRecordPort` (admin_notifications), `adminRolePort` (admin_roles),
`adminUserReadPort` (admin_users), `requireAdmin` / `requireAdminAny` (auth), `settingsReadPort`
(settings). No `nonBindingDependencies`.

## 2. Composition (`src/backend/index.ts`, `module-composition.md`)

- `ctx.di.register` own services: `staffAnnouncementService` (management + publish/withdraw),
  `staffAnnouncementInboxService` (recipient side), `staffAnnouncementReportService`,
  `staffAnnouncementErasureService` — each resolving foreign ports per use with
  `lazyPort<T>(ctx, '<literal>')`, `T` from `@endora-commerce/contracts` (or the platform kernel for
  `SettingsReadPort`). Never captured into a singleton.
- `const erasure = ctx.erasureGrant('staff_announcement.recipient.erase_for_admin_user')`, closed
  over by the erasure service, never registered in the container.
- `ctx.routes(async (app) => …)` registering `routes/routes.manage.ts`, `routes/routes.report.ts`,
  `routes/routes.inbox.ts`.
- No `ctx.di.providePort`: nothing else resolves this module (no published port in v1).
- No workers, subscribers, timers or boot hooks.
- `export const entities = [StaffAnnouncement, StaffAnnouncementAudienceEntry, StaffAnnouncementRecipient]`.
- No `catch` around a port call (`check:port-catches`).

## 3. Commands (`src/backend/commands/`)

One file per Command factory; actions as in `data-model.md` §6. Publish, withdraw and erase call the
bell port's `*Within` methods with the Command's `em`, so bell rows and announcement rows commit
together.

## 4. Generated artefacts and workspace wiring

- `backend/package.json` and `admin/package.json` gain `"@endora-commerce/mod-staff-announcements": "workspace:*"`.
- `pnpm --filter backend run composer:generate` (composition, manifest index, entities and migrations
  registries, admin `modules.generated.ts`, docs sidebar artefacts) and
  `pnpm --filter backend run manifests:generate` + `pnpm install --lockfile-only`; all committed.
- `.changeset/212-staff-announcements.md` — new package, `@endora-commerce/contracts` (new schemas,
  error codes, `Megaphone`, bell port additions), `@endora-commerce/mod-admin-notifications`.
