---
description: "Tasks for 212 — staff announcements with read confirmation"
---

# Tasks: Staff announcements with read confirmation

**Input**: `specs/212-staff-announcements/` — `spec.md`, `plan.md`, `research.md` (R-n),
`data-model.md`, `contracts/{admin-api,admin-ui,bell-port,module-manifest}.md`, `quickstart.md`.

**Tests**: required — Principle III (TDD, NN). In every phase the test tasks come first and must
fail before the implementation tasks start.

**Format**: `- [ ] T### [P?] [US?] Description — path(s)`. `[P]` = different files, no dependency on
an unfinished task in the same phase.

## Conventions for every task

- Read `AGENTS.md` and the routed documents the task touches before writing
  (`specs/conventions/module-composition.md`, `module-admin-surfaces.md`, `module-activation.md`,
  `module-migrations.md`, `module-i18n.md`, `audit-state.md`, `module-documentation.md`,
  `backend-test-suite.md`).
- `pnpm run build:packages` after editing any package, before running anything else.
- Command shorthands used in Verification lines:
  - `MOD` = `pnpm --filter @endora-commerce/mod-staff-announcements`
  - `CT` = `pnpm --filter @endora-commerce/contracts`
  - `BE` = `pnpm --filter backend exec vitest run` (contract/integration/perf files need the test
    services: `pnpm run dev:infra:test` and `TEST_DATABASE_URL`; a pull request does **not** run
    them — D-198 — so they are run locally and named in the MR description)
  - `ADM` = `pnpm --filter admin exec vitest run`
- Never commit with an AI trailer; commit with `-s`.
- **The module ships switched off** (FR-022). Every contract and integration file of Phases 5–11
  and 15 switches it on in its setup with `switchOnStaffAnnouncements(h)` from
  `backend/test/integration/staff_announcements/fixtures.ts` (T027a) — otherwise every route answers
  503 `MODULE_DISABLED`.
- **Every block leaves the pull request's `quality` job green.** A declaration lands in the same
  phase as what enforces it: the permission with its first gate (T034), the palette actions with
  the admin routes (T061), the docs page and the changeset as stubs in Phase 1 (T005), completed in
  Phase 15.
- **Each test task's targeted command** is the `Run:` line under it; [PG] marks a test that needs
  the services (`pnpm run dev:infra:test`, `TEST_DATABASE_URL`).

---

## Phase 1: Setup — package skeleton (blocks everything)

**Goal**: an empty but composable `staff_announcements` module in the workspace.

- [x] T001 Create the package by copying the scaffolding of `packages/modules/tasks` and trimming it:
  `packages/modules/staff_announcements/{package.json,tsconfig.json,tsconfig.build.json,tsconfig.ui.json,tsconfig.ui.build.json,tsconfig.ui.test.json,vitest.config.ts,tailwind.css,README.md,CHANGELOG.md,LICENSE}` —
  name `@endora-commerce/mod-staff-announcements`, `endora.id` `staff_announcements`, exports `.`,
  `./backend`, `./migrations`, `./admin`, `./test-support`, `./tailwind.css`, `./package.json`; files
  `dist`, `i18n`, `docs`, `tailwind.css`; vitest `name: 'mod-staff-announcements'`.
- [x] T002 Write the failing manifest test — `packages/modules/staff_announcements/src/backend/manifest.test.ts`:
  id, `dependencies` exactly `['admin_notifications','admin_roles','admin_users','auth','settings']`,
  activation `{ settingCode: 'staff_announcements.enabled', default: false }` and the setting's
  `defaultValue: false` (FR-022), setting
  `staff_announcements.acknowledgement_required_default` boolean default `false`, `erasureActions`,
  no `cliCommands` export (FR-010), `docs: { dir: 'docs' }` (permission: T034; actions:
  T061 extend this test).
  Run: `MOD exec vitest run src/backend/manifest.test.ts`
- [x] T003 Write `packages/modules/staff_announcements/src/manifest.ts` per
  `contracts/module-manifest.md` §1 **without** `permissions`, `actions` and `errorCodes` (added by
  T034, T061 and T011 with what enforces them). No `cliCommands` (no erasure trigger in v1).
- [x] T004 [P] Seed the bundles `packages/modules/staff_announcements/i18n/en.json` and `pl.json`
  (flat maps): settings group/name/description keys (copy the key shapes from
  `packages/modules/admin_notifications/i18n/en.json`) and `notifications.published.title`
  (en "Announcement: {title}", pl "Ogłoszenie: {title}"; key shape as
  `packages/modules/tasks/i18n/en.json` `notifications.*.title`, resolved by
  `packages/admin-shell/src/components/notifications/notification-text.ts`).
- [x] T005 [P] Create `packages/modules/staff_announcements/src/backend/index.ts` with an empty
  `registerModule(ctx)` and `export const entities = []`, and
  `packages/modules/staff_announcements/src/migrations/index.ts` (empty list, shape of
  `packages/modules/admin_notifications/src/migrations/index.ts`); a stub docs page
  `packages/modules/staff_announcements/docs/staff-announcements.md` (front matter `title`,
  `description`, one summary paragraph — completed in T075) with its Polish twin and pin as in T076
  (`check:docs-translations` runs in `quality`), and the changeset
  `.changeset/212-staff-announcements.md` (new package — completed in T077).
- [x] T006 Wire the workspace: add `"@endora-commerce/mod-staff-announcements": "workspace:*"` to
  `backend/package.json` and `admin/package.json`; run `pnpm install`,
  `pnpm --filter backend run manifests:generate`, `pnpm install --lockfile-only`,
  `pnpm --filter backend run composer:generate`; commit the regenerated `backend/src/*.generated.ts`,
  `backend/src/db/*.generated.ts`, `admin/src/modules.generated.ts`, `pnpm-lock.yaml`.

**Verification**: `MOD exec vitest run src/backend/manifest.test.ts` (green after T003);
`MOD run typecheck`; `pnpm --filter backend run composer:check`; `pnpm --filter backend run manifests:check`;
`pnpm --filter backend run check:module-docs`; `pnpm --filter backend run check:docs-translations`;
`pnpm --filter backend run check:release-intent -- --since origin/master`;
`pnpm --filter backend exec vitest run test/unit/_i18n/registered-bundles-shape.test.ts`.

---

## Phase 2: Foundational — contracts (API-first, blocks Phases 4–14)

**Goal**: every shape in `contracts/admin-api.md` exists as Zod, with error codes and the icon.

- [x] T007 Write failing schema tests — `packages/contracts/src/staff-announcements.test.ts`:
  audience union (`everyone` alone; `role` with uuid; `everyone`+`role` refused; duplicates refused;
  ≤ 50 entries; unknown `kind` refused), title ≤ 200 / body ≤ 20 000 (trimmed), create/update/publish
  bodies (`expectedVersion` required on update/publish), report and inbox response schemas,
  `labelSnapshot` ignored on input.
  Run: `CT exec vitest run src/staff-announcements.test.ts`
- [x] T008 Implement `packages/contracts/src/staff-announcements.ts` (schemas, types,
  `STAFF_ANNOUNCEMENT_TITLE_MAX`, `STAFF_ANNOUNCEMENT_BODY_MAX`, `STAFF_ANNOUNCEMENTS_PERMISSIONS`,
  `STAFF_ANNOUNCEMENTS_SETTING_CODES`, `STAFF_ANNOUNCEMENT_ERROR_CODES`) and re-export it from
  `packages/contracts/src/index.ts`.
- [x] T009 [P] Add the six `STAFF_ANNOUNCEMENT_*` codes to `ERROR_CODES` in
  `packages/contracts/src/errors.ts` (contracts/admin-api.md table) and their sentences to
  `packages/modules/staff_announcements/i18n/{en,pl}.json` (listed in the manifest by T011).
- [x] T010 [P] Add `'Megaphone'` to `KnownIconNameSchema` in `packages/contracts/src/admin-actions.ts`
  and the matching entry in `admin/src/lib/admin-actions/icon-map.ts`.
- [x] T011 Declare the manifest's `errorCodes` from `STAFF_ANNOUNCEMENT_ERROR_CODES` —
  `packages/modules/staff_announcements/src/manifest.ts` (and assert them in `manifest.test.ts`).

**Verification**: `CT exec vitest run src/staff-announcements.test.ts`; `CT run typecheck`;
`pnpm --filter backend run check:error-translations`;
`BE test/unit/_i18n/registered-bundles-shape.test.ts`; `MOD exec vitest run src/backend/manifest.test.ts`.

---

## Phase 3: Foundational — bell changes (foreign module `admin_notifications`; parallel stream B)

**Goal**: `contracts/bell-port.md` — `sourceModuleId`, presence filter, two `*Within` methods.
Independent of Phase 2 except `packages/contracts/src/index.ts` (no edit needed: the file already
re-exports `admin-notifications.ts`).

- [x] T012 [P] Write failing integration tests —
  `backend/test/integration/admin_notifications/source-module-presence.test.ts` (bad
  `sourceModuleId` refused; entry with `sourceModuleId` of a module switched off — use
  `withModuleOff` from `backend/test/helpers/off-state.ts` — absent from `GET
  /api/v1/admin/notifications` items and `unreadCount`; `POST …/:id/read` 404; `mark-all-read` leaves
  it unread; module back on → listed and unread; `null` rows unaffected).
  Run: `BE test/integration/admin_notifications/source-module-presence.test.ts` [PG]
- [x] T013 [P] Write failing integration tests —
  `backend/test/integration/admin_notifications/subject-methods.test.ts`
  (`removeBySubjectWithin` refuses `{ subjectType }` alone; removes by subject across recipients and
  by target across subjects, including `admin_notification_reads` rows; rolled back with the caller's
  transaction; `markReadBySubjectWithin` marks only the named person's entry).
  Run: `BE test/integration/admin_notifications/subject-methods.test.ts` [PG]
- [x] T014 Scaffold and write the migration —
  `pnpm --filter backend run migration:new -- --module admin_notifications --name source_module` →
  `packages/modules/admin_notifications/src/migrations/<stamp>_admin_notifications_source_module.ts`
  (column `source_module_id varchar(64) null`, indexes `(subject_type, subject_id)` and
  `(target_admin_user_id, subject_type)`; `down` drops them); register it in
  `packages/modules/admin_notifications/src/migrations/index.ts`.
- [x] T015 Add `sourceModuleId` to `AdminNotification`
  (`packages/modules/admin_notifications/src/backend/entities/admin-notification.entity.ts`), to
  `RecordAdminNotificationInput` / `AdminNotificationRecord` and the two port methods to
  `AdminNotificationRecordPort` in `packages/contracts/src/admin-notifications.ts` (JSDoc per
  contracts/bell-port.md §3).
- [x] T016 Implement validation and persistence of `sourceModuleId`, the presence predicate in
  `listForAdmin`, `countUnreadForAdmin`, `markRead`, `markAllRead`, and `removeBySubjectWithin`,
  `markReadBySubjectWithin` — `packages/modules/admin_notifications/src/backend/services/admin-notification-service.ts`
  (with `command-coverage-ignore` markers and reasons as on `recordWithin`).
- [x] T017 Expose the two methods on the port adapter —
  `packages/modules/admin_notifications/src/backend/services/admin-notification-port.ts`; pass
  `presentModuleIds` per request from `effectiveState` (`@endora-commerce/platform/kernel`) through
  `packages/modules/admin_notifications/src/backend/index.ts` into
  `packages/modules/admin_notifications/src/backend/routes.admin.ts`. `presentModuleIds` is a
  **required** input, like `includeBroadcasts` (no default: a caller that forgot to ask must not
  be answered with hidden rows); `src/backend/plugin.ts` (no callers in the tree) takes it as a
  required option too.
- [x] T018 Run `pnpm --filter backend run composer:generate`; commit
  `backend/src/db/migrations-registry.generated.ts`.

**Verification**: `BE test/integration/admin_notifications/source-module-presence.test.ts
test/integration/admin_notifications/subject-methods.test.ts test/integration/admin_notifications/record-within.test.ts
test/integration/admin_notifications/list.test.ts test/integration/admin_notifications/personal-bell-without-admin-read.test.ts
test/integration/admin_notifications/off-state.test.ts`; `BE test/unit/db/migrations-registry.test.ts`;
`pnpm --filter backend run check:command-coverage -- --strict`; `pnpm --filter backend run check:port-catches`.

---

## Phase 4: Foundational — module data and composition (blocks every user story)

**Goal**: the three tables, entities, test support, composition skeleton with ports resolved lazily.

- [x] T019 Write failing tests for the pure audience resolver —
  `packages/modules/staff_announcements/src/backend/domain/audience.test.ts` (everyone = active and
  not deleted only; roles = union, deduplicated; inactive/deleted excluded; recipient role snapshot =
  the account's role id + name, null when no role; a missing role id reported as `role_missing`).
  Run: `MOD exec vitest run src/backend/domain/audience.test.ts`
- [x] T020 [P] Write failing tests for the report classifier —
  `packages/modules/staff_announcements/src/backend/domain/report.test.ts`: the table in
  `data-model.md` §3 for both ack modes, erased rows always `former` + noLongerActive, deactivated
  after reading counts in read/acknowledged, withdrawn uses `inactive_at_withdrawal`, invariant
  `done + outstanding + noLongerActive = recipients` over generated combinations, `outstanding` filter.
  Run: `MOD exec vitest run src/backend/domain/report.test.ts`
- [x] T021 Implement `domain/audience.ts` and `domain/report.ts` —
  `packages/modules/staff_announcements/src/backend/domain/` (pure functions over plain records:
  `AdminUserRecord`, `AdminRoleRecord` from `@endora-commerce/contracts`).
- [x] T022 Scaffold and write the init migration —
  `pnpm --filter backend run migration:new -- --module staff_announcements --name init` →
  `packages/modules/staff_announcements/src/migrations/<stamp>_staff_announcements_init.ts` exactly as
  `data-model.md` §1–§3 (columns, defaults, check constraints, partial unique index, indexes, FK with
  cascade on audience entries only); register in `src/migrations/index.ts`.
- [x] T023 [P] Entities `staff-announcement.entity.ts`, `staff-announcement-audience-entry.entity.ts`,
  `staff-announcement-recipient.entity.ts` in
  `packages/modules/staff_announcements/src/backend/entities/` (`@GlobalEntity()`), listed in
  `export const entities` of `src/backend/index.ts`.
- [x] T024 [P] `packages/modules/staff_announcements/src/test-support/index.ts` —
  `volatileTables` per `data-model.md` §7.
- [x] T025 Audit allowlist and snapshot helper —
  `packages/modules/staff_announcements/src/backend/services/audit-state.ts`
  (`STAFF_ANNOUNCEMENTS_AUDIT_KEYS`, `snapshotAnnouncement()`), with
  `services/audit-state.test.ts` asserting the snapshot's keys ⊆ the allowlist.
  Run: `MOD exec vitest run src/backend/services/audit-state.test.ts`
- [x] T026 Composition skeleton in `src/backend/index.ts`: service registrations resolving
  `adminNotificationRecordPort`, `adminUserReadPort`, `adminRolePort`, `settingsReadPort` with
  `lazyPort<T>(ctx, '<literal>')` per use; `ctx.erasureGrant('staff_announcement.recipient.erase_for_admin_user')`;
  `ctx.routes` registering three empty route files `src/backend/routes/routes.{manage,report,inbox}.ts`.
- [x] T027 `pnpm --filter backend run composer:generate` (entities + migrations registries); commit.
- [x] T027a Test fixture `backend/test/integration/staff_announcements/fixtures.ts`:
  `switchOnStaffAnnouncements(h)` (writes `staff_announcements.enabled = true` through the settings
  API and waits for the presence refresh — precedent `setSetting` in
  `backend/test/integration/related_payers/fixtures.ts`), plus `makeAdmin(h, { roleId, status })`,
  `makeRole(h, codes)` and `publish(h, input)` helpers shared by Phases 5–11.

**Verification**: `MOD exec vitest run src/backend/domain src/backend/services/audit-state.test.ts`;
`BE test/unit/db/migrations-registry.test.ts test/unit/db/fk-dependency-drift.test.ts`;
`pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:module-boundary && pnpm --filter backend run check:container-imports`;
`BE test/contract/kernel/harness-parity.test.ts`; `pnpm run setup` migrates clean.

---

## Phase 5: User Story 1 — publish to the right people (P1) 🎯 MVP

**Goal**: create/edit a draft, publish it to everyone or roles; each recipient gets an unread bell
entry; non-recipients see nothing. **Independent test**: publish to one role; a member sees the bell
entry, a member of another role does not.

- [x] T028 [P] [US1] Failing contract tests — `backend/test/contract/staff_announcements/admin-api.test.ts`
  (POST create 201 shape, GET detail, PATCH draft with `expectedVersion`, stale version 409
  `STAFF_ANNOUNCEMENT_VERSION_CONFLICT`, `GET /audience-options` shape, publish 200 shape, publish of
  an incomplete draft 422 `STAFF_ANNOUNCEMENT_INCOMPLETE` with `details.fields`).
  Run: `BE test/contract/staff_announcements/admin-api.test.ts` [PG]
- [x] T029 [P] [US1] Failing permission tests — `backend/test/contract/staff_announcements/permissions.test.ts`
  (every management route 403 without `staff_announcements:manage`, 401 signed out; US1 AS-5).
  Run: `BE test/contract/staff_announcements/permissions.test.ts` [PG]
- [x] T030 [P] [US1] Failing integration tests — `backend/test/integration/staff_announcements/publish-delivery.test.ts`:
  US1 AS-1…AS-4 (role recipient sees unread bell entry with `titleMessage` and `linkPath` in the
  bell API, and `source_module_id = 'staff_announcements'` on the `admin_notifications` row (read
  from the database — the bell payload does not carry it); other role does not; everyone reaches active staff incl. no-role accounts and a
  role without `admin:read` (FR-005); draft writes no bell entry); several roles = union without
  duplicates; inactive/deleted never recipients; zero-recipient publish allowed with
  `recipientCount: 0`; concurrent publish → one 200, one 409 `STAFF_ANNOUNCEMENT_NOT_DRAFT`; published
  title/body/audience/ack not editable (FR-016); audience label snapshot survives role rename/delete;
  500-recipient publish completes in one transaction; A-3: an admin who joins the role after
  publication is not a recipient (no bell entry, 404 on open); one who leaves the role after
  publication stays a recipient, keeps `role_name_at_publication` and still sees and opens it.
  Run: `BE test/integration/staff_announcements/publish-delivery.test.ts` [PG]
- [x] T031 [P] [US1] Failing audit sentinel test —
  `packages/modules/staff_announcements/src/backend/commands/announcement-commands.audit.test.ts`
  (create/update/publish through a real `CommandBus` with a recording audit port; title/body
  sentinels absent via `expectNoAuditValues` from `@endora-commerce/test-kit/audit`;
  `changedFields` names `title`/`body`).
  Run: `MOD exec vitest run src/backend/commands/announcement-commands.audit.test.ts`
- [x] T032 [US1] Commands `create.command.ts`, `update.command.ts`, `publish.command.ts` in
  `packages/modules/staff_announcements/src/backend/commands/` (publish: lock, completeness check,
  role existence via `adminRolePort`, resolve via `domain/audience.ts`, insert recipients, refresh
  audience `label_snapshot`, `recordWithin` per recipient per research R-3, set
  `recipient_count`/`published_*`, `version+1`).
- [x] T033 [US1] `services/announcement-service.ts` (create/update/get/publish, audience options,
  live author/publisher names via one `adminUserReadPort.findByIds`).
- [x] T034 [US1] Routes in `src/backend/routes/routes.manage.ts`: POST/GET/PATCH, `GET /audience-options`,
  `POST /:id/publish`, all `preHandler: requireAdmin('staff_announcements:manage')`, Zod-validated with
  the contracts schemas; static paths before `/:id`. In the same task declare the permission in
  `src/manifest.ts` (`contracts/module-manifest.md` §1), its label
  `adminRoles.permission.staff_announcements:manage` in both bundles, and assert it in
  `manifest.test.ts`.

**Verification**: `BE test/contract/staff_announcements/admin-api.test.ts test/contract/staff_announcements/permissions.test.ts test/integration/staff_announcements/publish-delivery.test.ts test/contract/admin_users/permission-inventory.test.ts`;
`MOD exec vitest run src/backend/commands src/backend/manifest.test.ts`; `pnpm --filter backend run check:command-coverage -- --strict`.

---

## Phase 6: User Story 2 — read and acknowledge (P1)

**Goal**: opening the announcement records the first read; "I have read it" records the
acknowledgement once; mark-all-read records nothing. **Independent test**: open from the bell → read
date recorded; ack-required stays unacknowledged until the action.

- [x] T035 [P] [US2] Failing integration tests — `backend/test/integration/staff_announcements/read-acknowledge.test.ts`:
  US2 AS-1…AS-6 (open returns body and records `first_read_at`; open marks the bell entry read; re-open
  keeps the first date and writes no audit entry; two concurrent opens → one date; acknowledge
  required → recorded once, second call idempotent; not required → 409
  `STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED`; acknowledge before open sets both dates; bell
  `mark-all-read` records no read (SC-005); non-recipient 404 on open/ack (FR-006); manager who is
  not a recipient 404 on `/my-announcements/:id/open`; author who is a recipient is unread until
  opening (edge case)).
  Run: `BE test/integration/staff_announcements/read-acknowledge.test.ts` [PG]
- [x] T036 [P] [US2] Failing contract test cases in `backend/test/contract/staff_announcements/admin-api.test.ts`
  for `POST /my-announcements/:id/open` and `/acknowledge` response shapes, and a recipient with **no**
  role permissions succeeding (FR-005).
  Run: `BE test/contract/staff_announcements/admin-api.test.ts` [PG]
- [x] T037 [US2] Commands `open.command.ts`, `acknowledge.command.ts` in
  `packages/modules/staff_announcements/src/backend/commands/` (guarded `update … where first_read_at is null`,
  `skipAudit` on no change; open calls `markReadBySubjectWithin`; names-only audit state).
- [x] T038 [US2] `services/inbox-service.ts` (`open`, `acknowledge`). Look the recipient row up by
  `(announcement_id, admin_user_id)` **without** a status filter, then decide by the
  announcement's status: `withdrawn` → `open` 404 `NOT_FOUND` ("without a trace"), `acknowledge`
  409 `STAFF_ANNOUNCEMENT_WITHDRAWN`; no row (non-recipient, draft, erased link) → 404 for both.
- [x] T039 [US2] Routes `POST /api/v1/admin/my-announcements/:id/open` and `/acknowledge` in
  `src/backend/routes/routes.inbox.ts`, `preHandler: requireAdmin()`.

**Verification**: `BE test/integration/staff_announcements/read-acknowledge.test.ts test/contract/staff_announcements/admin-api.test.ts`;
`MOD exec vitest run src/backend/commands`.

---

## Phase 7: User Story 3 — the read report (P1)

**Goal**: per-recipient rows, totals that add up (FR-014), outstanding filter, access only with the
report gate at the time of viewing. **Independent test**: role of three; one opens, one acknowledges;
check rows and totals.

- [x] T040 [P] [US3] Failing integration tests — `backend/test/integration/staff_announcements/report.test.ts`:
  US3 AS-1…AS-7 (read date per person; outstanding list; three states with ack; totals rule for both
  modes; deactivated-before-reading → noLongerActive, deactivated-after-reading → read; deleted
  account; recipient without report access 403 (A-10, SC-006); author who lost `manage` 403 (FR-015);
  draft → 404; role name at publication shown after the role was renamed/deleted).
  Run: `BE test/integration/staff_announcements/report.test.ts` [PG]
- [x] T041 [P] [US3] Failing perf test — `backend/test/perf/staff_announcements/report-500.perf.test.ts`
  (seed 500 recipients with mixed states; `GET …/report` < 2 s, SC-004).
  Run: `PERF_RUN=true BE test/perf/staff_announcements/report-500.perf.test.ts` [PG]
- [x] T042 [US3] `services/report-service.ts` — one recipient query, one `adminUserReadPort.findByIds`
  for non-erased ids, `domain/report.ts` for rows/totals, `filter` applied after totals.
- [x] T043 [US3] Route `GET /api/v1/admin/staff-announcements/:id/report` in
  `src/backend/routes/routes.report.ts` with `preHandler: requireAdminAny(['staff_announcements:manage'])`
  written literally; export `REPORT_ACCESS_PERMISSIONS` from `src/backend/routes/routes.report.ts`
  for tests and mirror it in the admin layer (T061).

**Verification**: `BE test/integration/staff_announcements/report.test.ts`; `PERF_RUN=true BE test/perf/staff_announcements/report-500.perf.test.ts`;
`MOD exec vitest run src/backend/domain/report.test.ts`.

---

## Phase 8: User Story 4 — acknowledgement default in Settings (P2)

**Goal**: per-announcement switch pre-filled from the platform default (factory off), locked after
publish. **Independent test**: one announcement with and one without acknowledgement behave per US2.

- [x] T044 [P] [US4] Failing integration tests — `backend/test/integration/staff_announcements/acknowledgement-default.test.ts`:
  US4 AS-1…AS-3 (`GET /form-defaults` = setting, factory `false`; create without the field takes the
  setting; changing the setting leaves existing drafts' values; PATCH of `requiresAcknowledgement` on
  a published announcement 409 `STAFF_ANNOUNCEMENT_NOT_DRAFT`; the setting appears in the generic
  Settings API under group `staff_announcements`).
  Run: `BE test/integration/staff_announcements/acknowledgement-default.test.ts` [PG]
- [x] T045 [US4] Read the setting through `settingsReadPort.get(code, null, z.boolean())` in
  `services/announcement-service.ts` (default on create) and add `GET
  /api/v1/admin/staff-announcements/form-defaults` to `src/backend/routes/routes.manage.ts` (before
  `/:id`).

**Verification**: `BE test/integration/staff_announcements/acknowledgement-default.test.ts test/contract/staff_announcements/admin-api.test.ts`.

---

## Phase 9: User Story 5 — My announcements (P2)

**Goal**: the recipient's own list, independent of the bell. **Independent test**: more than 50 bell
entries push the announcement out of the bell; it is still listed and openable.

- [x] T046 [P] [US5] Failing integration tests — `backend/test/integration/staff_announcements/inbox.test.ts`:
  US5 AS-1…AS-2 (published, non-withdrawn, own only, newest first, read/ack state, cursor paging,
  `state=unread|unacknowledged` filters, `unreadCount`; after 51 later personal bell entries the
  announcement is archived in the bell but listed and openable; drafts and other people's
  announcements never listed).
  Run: `BE test/integration/staff_announcements/inbox.test.ts` [PG]
- [x] T047 [US5] `listMine` in `services/inbox-service.ts` (join recipients → announcements,
  `status = 'published'`, index `(admin_user_id, created_at desc)`, cursor on `published_at|id`).
- [x] T048 [US5] Route `GET /api/v1/admin/my-announcements` in `src/backend/routes/routes.inbox.ts`
  (`requireAdmin()`).

**Verification**: `BE test/integration/staff_announcements/inbox.test.ts`.

---

## Phase 10: User Story 6 — lifecycle (P3)

**Goal**: list with progress, delete drafts, withdraw published. **Independent test**: draft → publish
→ withdraw; check bells, lists and report at each step.

- [x] T049 [P] [US6] Failing integration tests — `backend/test/integration/staff_announcements/lifecycle.test.ts`:
  US6 AS-1…AS-4 (draft save delivers nothing; withdraw removes every recipient's bell entry and list
  entry without any new notification; open after withdrawal 404; acknowledge after withdrawal 409
  `STAFF_ANNOUNCEMENT_WITHDRAWN` and nothing recorded; withdrawn report viewable, marked withdrawn and
  frozen — a deactivation after withdrawal does not change totals; withdraw a draft 409
  `STAFF_ANNOUNCEMENT_NOT_PUBLISHED`; list shows title, author, status, publication date, audience,
  "n of m read"; DELETE draft 204, DELETE published/withdrawn 409 `STAFF_ANNOUNCEMENT_NOT_DRAFT`).
  Run: `BE test/integration/staff_announcements/lifecycle.test.ts` [PG]
- [x] T050 [P] [US6] Extend `backend/test/contract/staff_announcements/admin-api.test.ts` with list,
  delete and withdraw shapes; extend the audit sentinel test (T031 file) with delete and withdraw.
  Run: `BE test/contract/staff_announcements/admin-api.test.ts` [PG]; `MOD exec vitest run src/backend/commands/announcement-commands.audit.test.ts`
- [x] T051 [US6] Commands `delete.command.ts`, `withdraw.command.ts` in
  `packages/modules/staff_announcements/src/backend/commands/` (withdraw: lock, one `findByIds` to set
  `inactive_at_withdrawal`, `removeBySubjectWithin(em, { subjectType: 'staff_announcement', subjectId })`).
- [x] T052 [US6] `list` with grouped progress counts in `services/announcement-service.ts`;
  routes `GET /api/v1/admin/staff-announcements`, `DELETE /:id`, `POST /:id/withdraw` in
  `src/backend/routes/routes.manage.ts`.

**Verification**: `BE test/integration/staff_announcements/lifecycle.test.ts test/contract/staff_announcements/admin-api.test.ts`;
`MOD exec vitest run src/backend/commands`.

---

## Phase 11: Cross-cutting backend — erasure and off state

**Goal**: FR-010/FR-015b erasure; FR-022/FR-022a off state on both axes.

- [x] T053 [P] Failing integration tests — `backend/test/integration/staff_announcements/erasure.test.ts`:
  the Command nulls the person's columns and sets `erased_at` on every row, removes their
  announcement bell entries, writes one audit entry with counts only (no entry when nothing to erase);
  report row becomes `former`, no dates, counted in recipients and noLongerActive even while the
  person is still active (FR-015b); the erased person's `GET /my-announcements` no longer lists
  those announcements and their bell holds no entry for them; open/ack → 404 and nothing recorded;
  erasure after withdrawal: the withdrawn report's row becomes `former` and its totals still add
  up (FR-017); authorship ids are untouched; the
  Command is refused without the erasure grant (`COMMAND_ERASURE_UNBOUND`); no HTTP route can erase
  or edit a recipient row, and the package declares no `cliCommands` (FR-010, no trigger in v1).
  The Command is run through the composed `CommandBus` with the module's grant (via
  `staffAnnouncementErasureService` from the test container).
  Run: `BE test/integration/staff_announcements/erasure.test.ts` [PG]
- ~~T054~~ removed (owner ruling H1: no erasure trigger in v1).
- [x] T055 [P] Failing off-state test — `backend/test/integration/staff_announcements/off-state.test.ts`
  using `withModuleOff` / `expectModuleAbsent` (`backend/test/helpers/off-state.ts`), both axes:
  on a fresh install (no stored activation) the module is absent until switched on — routes 503,
  setting group absent; after switching on: every route answers; then off again:
  every route 503 `MODULE_DISABLED`; no served palette action, nav entry or settings group; the
  setting not editable; announcement bell entries absent from list and unread count; re-enable
  restores rows, read records and unread bell entries; bell activation off refused with 409
  `MODULE_DEPENDENTS_PRESENT` and `details.blockedBy: ['staff_announcements']`; announcements
  activation on refused while the bell is off
  (`MODULE_DEPENDENCIES_ABSENT`); switching the bell back on leaves announcements off;
  `module:disable admin_notifications --cascade` disables announcements too. (Palette and nav
  absence are asserted again in T079/T058 once T061 has declared them — here they would pass
  vacuously.)
  Run: `BE test/integration/staff_announcements/off-state.test.ts` [PG]
- [x] T056 Command `erase-recipient.command.ts` in `src/backend/commands/` (declared erasure, carries
  the grant, objectType `admin_user`) and `services/erasure-service.ts` (closes over the grant, runs
  the Command under a system scope). Registered in the container; **no** trigger (no route, no CLI,
  no subscriber) in v1.
- ~~T057~~ removed (owner ruling H1: no erasure trigger in v1).

**Verification**: `BE test/integration/staff_announcements/erasure.test.ts test/integration/staff_announcements/off-state.test.ts`;
`pnpm --filter backend run check:entry-presence`;
`pnpm --filter backend run check:subscribe-seam`; `pnpm --filter backend run check:port-catches`.

### ✅ Review checkpoint A — backend block (after Phase 11)

Parallel review on the diff so far (`code-reviewer`, `security-engineer`, `qa-engineer`, a model
other than the author's): authz matrix (manage / report / recipient / non-recipient / signed out),
FR-006 404 indistinguishability, erasure completeness, Command coverage and audit sentinels, the
bell change's backward compatibility (every existing `admin_notifications` integration file green),
transaction boundaries of publish/withdraw/erase. Fix before the UI block starts.

---

## Phase 12: UI — foundation, management list and editor (US1, US4)

**Goal**: contributions registered; authors can list, compose, save, publish.

- [x] T058 [P] [US1] Failing contribution test — `packages/modules/staff_announcements/src/admin/index.test.ts`
  (routes, gates, nav sections/icons, static before `/:id`, factories are dynamic imports); and
  extend `backend/test/integration/staff_announcements/off-state.test.ts` (T055) with nav-entry
  and palette-action absence while off, presence after switching on, now that T061 declares them.
  Run: `MOD exec vitest run src/admin/index.test.ts`;
  `BE test/integration/staff_announcements/off-state.test.ts` [PG]
- [x] T059 [P] [US1] Failing component tests — `admin/test/modules/staff_announcements/editor.test.tsx`
  (new form pre-fills the switch from `/form-defaults` on and off — US4 AS-1; audience radio/role
  multi-select with member counts; save draft; publish confirm names recipient count and warns at
  0; `STAFF_ANNOUNCEMENT_INCOMPLETE` maps to field errors and focuses the first; version conflict
  offers reload; counters at 200 / 20 000).
  Run: `ADM test/modules/staff_announcements/editor.test.tsx`
- [x] T060 [P] [US6] Failing component tests — `admin/test/modules/staff_announcements/list.test.tsx`
  (columns, status labels from the bundle, progress text, empty state, status filter).
  Run: `ADM test/modules/staff_announcements/list.test.tsx`
- [x] T061 [US1] `src/admin/index.ts` and `src/admin/api.ts` (typed client over the contracts
  schemas; `REPORT_ACCESS_PERMISSIONS` constant) — `packages/modules/staff_announcements/src/admin/`;
  in the same task declare the three palette actions in `src/manifest.ts` (contracts/admin-ui.md
  §2) with their `actions.*` and `nav.*` keys in both bundles, and extend `manifest.test.ts`.
- [x] T062 [US1] Components `AudiencePicker.tsx`, `StatusBadge.tsx` —
  `packages/modules/staff_announcements/src/admin/components/`.
- [x] T063 [US1] Pages `StaffAnnouncementEditorPage.tsx` and `StaffAnnouncementsPage.tsx` —
  `packages/modules/staff_announcements/src/admin/pages/` (contracts/admin-ui.md §3.1–§3.2).
- [x] T064 [US1] All UI strings in `packages/modules/staff_announcements/i18n/{en,pl}.json`.

**Verification**: `MOD exec vitest run src/admin/index.test.ts src/backend/manifest.test.ts`; `ADM test/modules/staff_announcements/editor.test.tsx test/modules/staff_announcements/list.test.tsx`;
`BE test/integration/staff_announcements/off-state.test.ts` [PG];
`MOD run typecheck`; `ADM test/unit/palette-coverage.test.ts`; `pnpm --filter backend run check:action-route-permissions`;
`BE test/unit/_i18n/registered-bundles-shape.test.ts`.

---

## Phase 13: UI — recipient side (US2, US5)

**Goal**: *My announcements* list and the announcement page with "I have read it".

- [x] T065 [P] [US2] Failing component tests — `admin/test/modules/staff_announcements/announcement-body.test.tsx`
  (paragraphs, line breaks, http/https links with `rel="noopener noreferrer"`, `<script>` and
  `javascript:` rendered as text, no `dangerouslySetInnerHTML`).
  Run: `ADM test/modules/staff_announcements/announcement-body.test.tsx`
- [x] T066 [P] [US2] Failing component tests — `admin/test/modules/staff_announcements/my-announcement.test.tsx`
  (calls `open` once on mount; ack button only when required and not acknowledged; after ack shows
  the date and hides the button; 404 → "not available"; 409 withdrawn → message, button gone).
  Run: `ADM test/modules/staff_announcements/my-announcement.test.tsx`
- [x] T067 [P] [US5] Failing component tests — `admin/test/modules/staff_announcements/my-announcements.test.tsx`
  (newest first, state labels, filters, empty state, row link).
  Run: `ADM test/modules/staff_announcements/my-announcements.test.tsx`
- [x] T068 [US2] `components/AnnouncementBody.tsx` and `pages/MyAnnouncementPage.tsx` —
  `packages/modules/staff_announcements/src/admin/`.
- [x] T069 [US5] `pages/MyAnnouncementsPage.tsx` — `packages/modules/staff_announcements/src/admin/pages/`.
- [x] T070 [US2] Strings in `packages/modules/staff_announcements/i18n/{en,pl}.json`.

**Verification**: `ADM test/modules/staff_announcements/announcement-body.test.tsx test/modules/staff_announcements/my-announcement.test.tsx test/modules/staff_announcements/my-announcements.test.tsx`;
`MOD run typecheck`.

---

## Phase 14: UI — report and published detail (US3, US6)

**Goal**: the report screen and the read-only detail with withdraw.

- [x] T071 [P] [US3] Failing component tests — `admin/test/modules/staff_announcements/report.test.tsx`
  (stat tiles incl. Acknowledged only when required; All/Outstanding toggle refetches; "Former staff
  member" row without dates; "No longer active" marker; withdrawn header "Withdrawn — frozen").
  Run: `ADM test/modules/staff_announcements/report.test.tsx`
- [x] T072 [P] [US6] Failing component tests — `admin/test/modules/staff_announcements/detail.test.tsx`
  (read-only view; *View report* only with report access; *Withdraw* only when published, behind a
  confirm dialog; no delete control).
  Run: `ADM test/modules/staff_announcements/detail.test.tsx`
- [x] T073 [US3] `components/ReportTotals.tsx`, `pages/StaffAnnouncementReportPage.tsx` —
  `packages/modules/staff_announcements/src/admin/`.
- [x] T074 [US6] `pages/StaffAnnouncementDetailPage.tsx` (and status-based switch on
  `/staff-announcements/:id`) — `packages/modules/staff_announcements/src/admin/pages/`; strings in
  `i18n/{en,pl}.json`.

**Verification**: `ADM test/modules/staff_announcements/report.test.tsx test/modules/staff_announcements/detail.test.tsx`;
`MOD run typecheck && MOD run lint`; `pnpm --filter admin run typecheck`.

### ✅ Review checkpoint B — UI block (after Phase 14)

Parallel review (`designer` + `code-reviewer` + `qa-engineer`, different model from the author):
ux-laws skill checklist (states, WCAG 2.2 AA, focus, confirm dialogs), Polish copy, no raw codes on
screen, link rendering safety, quickstart §1–§6 walked on a dev instance.

---

## Phase 15: Polish — docs, inventory checks, generated artefacts, release intent

- [x] T075 [P] Documentation page (en) — `packages/modules/staff_announcements/docs/staff-announcements.md`
  (front matter `title`, `description`; authoring, recipients, acknowledgement and its Settings
  default, the report and its totals, who can see what, withdrawal; switching the feature **on**
  (it ships off, also on upgrade) and the bell dependency (bell off refused while on; on refused
  while the bell is off); what an erasure removes (read/ack dates, role at publication, the link —
  the person loses those announcements) and what it does not (authorship, the platform audit log
  under its own retention), and that no way to start an erasure ships in v1; no relative links to
  sibling modules or the site tree — FR-023).
- [x] T076 Polish page — `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/staff-announcements.md`
  (headings keep the English ids, `{#…}`), then `pnpm --filter backend run docs:translations:pin
  packages/modules/staff_announcements/docs/staff-announcements.md` →
  `docs/translation-cache/pl/packages--modules--staff_announcements--docs--staff-announcements.md.json`.
- [x] T077 [P] Changeset `.changeset/212-staff-announcements.md` (new package; contracts: schemas,
  error codes, `Megaphone`, bell port additions; `mod-admin-notifications`: `sourceModuleId`,
  presence filter, two port methods).
- [x] T078 Regenerate and commit: `pnpm --filter backend run composer:generate`,
  `pnpm --filter backend run manifests:generate`, `pnpm install --lockfile-only`;
  `UPDATE_OPENAPI_BASELINE=1 pnpm --filter backend exec vitest run test/contract/kernel/openapi-baseline.test.ts`
  and review the fixture diff (`backend/test/fixtures/openapi-baseline.json`).
  *Done: the generators and the re-recorded baseline changed nothing — every
  artefact was already current.*
- [x] T079 [P] Palette contract test — `backend/test/contract/staff_announcements/palette-actions.test.ts`
  (by default — module off — no action is served to anyone; after switching it on: three actions
  to a manager, only `open-my-announcements` to a role without `manage`; none after switching off) — precedent `backend/test/contract/tasks/palette-actions.test.ts`.
  *Done: the shared harness boots every module activated, so the test switches the module off
  first to stand for its shipped state.*
  Run: `BE test/contract/staff_announcements/palette-actions.test.ts` [PG]
- [x] T080 Run the estate's checks and fix findings (never widen a band or add a ledger entry a
  declaration would answer).
  *Done: every backend `check:*`, `composer:check`, `manifests:check`, `overlay:check`,
  `check:naming`, `check:language` and `check:pdfmake-footprint`. Two findings, both fixed:
  `check:off-state-coverage` could not read the imported `MODULE_ID` in
  `test/integration/staff_announcements/off-state.test.ts` (now a file-local literal), and
  `check:docs-translations` found the Polish module reference missing the permission and palette
  rows (mirrored and re-pinned). `check:release-intent` gives no verdict on a clone without a `v*`
  tag and was not worked around.*

**Verification**: `BE test/contract/admin_users/permission-inventory.test.ts test/unit/_i18n/registered-bundles-shape.test.ts test/contract/staff_announcements/palette-actions.test.ts test/contract/kernel/openapi-baseline.test.ts test/contract/kernel/harness-parity.test.ts`;
`ADM test/unit/palette-coverage.test.ts`;
`pnpm --filter backend run check:action-route-permissions && pnpm --filter backend run check:module-docs && pnpm --filter backend run check:docs-translations && pnpm --filter backend run check:error-translations && pnpm --filter backend run check:release-intent -- --since origin/master`;
`pnpm --filter backend run composer:check && pnpm --filter backend run manifests:check`;
`pnpm run check:naming && pnpm run check:language`; `pnpm -r run typecheck`; `pnpm -r run lint`;
`pnpm --filter backend run test:unit:fast`; `MOD run test`; `pnpm --filter docs run build`;
quickstart §7–§8.

---

## Dependencies and execution order

```text
Phase 1 ──► Phase 2 ──► Phase 4 ──► Phase 5 (US1) ──► Phase 6 (US2) ──► Phase 7 (US3)
        └─► Phase 3 (bell, stream B) ──┘            └─► Phase 8 (US4)   Phase 9 (US5, after 6)
                                                       Phase 10 (US6, after 5; uses bell T016)
Phase 11 after 5, 6, 10 and 3 ──► checkpoint A ──► Phases 12–14 ──► checkpoint B ──► Phase 15
```

- Phase 3 needs only Phase 1 (it touches no file of Phases 2/4). Phase 5 needs Phase 3 merged in
  (publish writes `sourceModuleId`).
- US2, US3, US5 depend on US1's publish (recipients must exist); US4 depends only on Phase 4 and the
  create Command of US1; US6 depends on US1.
- UI phases start after checkpoint A (they need the routes to verify end to end). Stream C owns
  `i18n/{en,pl}.json` for UI keys only from then on; until checkpoint A only stream A edits the
  bundles.

## Builder blocks (≤ 4 phases each) and parallel streams

| Block | Phases | Stream | Owns (files no other stream edits) |
| --- | --- | --- | --- |
| A1 | 1, 2, 4 | A — module | `packages/modules/staff_announcements/**` (backend, migrations, i18n, test-support), `packages/contracts/src/{staff-announcements.ts,staff-announcements.test.ts,errors.ts,admin-actions.ts,index.ts}`, `admin/src/lib/admin-actions/icon-map.ts`, `backend/package.json`, `admin/package.json`, `backend/test/integration/staff_announcements/fixtures.ts` |
| A2 | 3 | B — bell | `packages/modules/admin_notifications/**`, `packages/contracts/src/admin-notifications.ts`, `backend/test/integration/admin_notifications/**` |
| B | 5, 6, 7, 8 | A | `packages/modules/staff_announcements/src/backend/**`, `backend/test/{contract,integration,perf}/staff_announcements/**` |
| C | 9, 10, 11 | A | same as B |
| — | checkpoint A | reviewers | — |
| D | 12, 13, 14 | C — UI | `packages/modules/staff_announcements/src/admin/**`, `src/manifest.ts` `actions` (T061), `admin/test/modules/staff_announcements/**`, `i18n/{en,pl}.json` (after checkpoint A), `backend/test/integration/staff_announcements/off-state.test.ts` (T058 extension only) |
| — | checkpoint B | reviewers | — |
| E | 15 | A | docs, changeset, generated artefacts, `docs/i18n/pl/**`, `docs/translation-cache/pl/**`, OpenAPI fixture |

Generated files (`backend/src/*.generated.ts`, `backend/src/db/*.generated.ts`,
`admin/src/modules.generated.ts`, `pnpm-lock.yaml`) are regenerated by whichever stream merges last,
never hand-merged. Streams A and B both run `composer:generate`; B's migration registry change is
rebased, then regenerated.

## Parallel examples

- Phase 3: T012 and T013 together; then T014–T017 in order.
- Phase 4: T019 and T020 together; T023 and T024 together after T022.
- Phase 5: T028, T029, T030, T031 together (all test files), then T032 → T033 → T034.
- Phase 12–14: every test task in a phase together; components before pages.

## FR → test trace (Principle III)

| FR | Test file(s) |
| --- | --- |
| FR-001, FR-002, FR-003, FR-004 | `publish-delivery.test.ts`, `admin-api.test.ts`, `domain/audience.test.ts` |
| FR-002a | `staff-announcements.test.ts` (union), `publish-delivery.test.ts` (audience snapshot) |
| FR-005, FR-006 | `publish-delivery.test.ts`, `read-acknowledge.test.ts`, `admin-api.test.ts` |
| FR-007, FR-008, FR-009 | `read-acknowledge.test.ts`, `my-announcement.test.tsx` |
| FR-010, FR-015b | `erasure.test.ts`, `manifest.test.ts` (no `cliCommands`), `domain/report.test.ts` |
| FR-011 | `inbox.test.ts`, `my-announcements.test.tsx` |
| FR-012 | `acknowledgement-default.test.ts`, `editor.test.tsx`, `manifest.test.ts` |
| FR-013, FR-014 | `domain/report.test.ts`, `report.test.ts`, `report.test.tsx` |
| FR-015, FR-015a | `report.test.ts`, `permissions.test.ts` |
| FR-016, FR-017, FR-018 | `lifecycle.test.ts`, `publish-delivery.test.ts`, `detail.test.tsx` |
| FR-019 | `permission-inventory.test.ts`, `palette-actions.test.ts`, `palette-coverage.test.ts`, `index.test.ts` |
| FR-020 | `announcement-commands.audit.test.ts`, `lifecycle.test.ts` |
| FR-021 | `registered-bundles-shape.test.ts`, component tests (bundle keys) |
| FR-022, FR-022a | `off-state.test.ts` (incl. default off), `manifest.test.ts`, `palette-actions.test.ts`, `source-module-presence.test.ts` |
| FR-023 | `check:module-docs`, `check:docs-translations`, docs build |
| SC-004 | `perf/staff_announcements/report-500.perf.test.ts` |

## Implementation strategy

MVP = Phases 1–6 (publish + read). Then US3 (the manager's question), US4–US6, erasure and off
state, then the UI block. Each story phase is independently testable through its integration file.
