# Implementation Plan: Staff announcements with read confirmation

**Branch**: `feat/212-staff-announcements` | **Date**: 2026-12-14 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `specs/212-staff-announcements/spec.md` (clarify and
analyze complete, 2026-12-14; owner rulings H1–H4 in its analyze session)

## Summary

Managers write an announcement (title, plain-text body, recipients = everyone or roles, optional
"I have read it"), publish it to a frozen list of staff, and read a per-recipient report of who has
read or acknowledged it. A new operator-toggleable module, `staff_announcements`, owns the aggregate,
the per-recipient read record, the permission, two settings, the admin screens and a declared
erasure. Delivery reuses the admin notification bell: one personal bell entry per recipient, written
inside the publish Command through the bell's existing co-transactional port. "Read" is recorded
only when the recipient opens the announcement page, so the bell's *mark all as read* never counts.
The bell gains three additive capabilities so that announcements can disappear from it on withdrawal
and erasure, and so that a switched-off module's entries are hidden from every bell (FR-022).

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js ≥ 22.22.2 (AGENTS.md § Stack)
**Primary Dependencies**: existing only — Fastify, MikroORM (PostgreSQL), Zod, React 19 +
react-router-dom 7 + admin-kit. **No new runtime, dev or workspace dependency** beyond the new
module package itself.
**Storage**: PostgreSQL — three new tables owned by `staff_announcements`; one column + two indexes
on `admin_notifications` (owner's migration).
**Testing**: Vitest — co-located unit tests (`test:unit:fast`), `backend/test/contract/…`,
`backend/test/integration/…`, `backend/test/perf/…`; module admin tests via the package's own
vitest config.
**Target Platform**: the platform backend (Linux server) and the admin SPA.
**Project Type**: monorepo web application (backend modules + admin).
**Performance Goals**: report for 500 recipients < 2 s (SC-004); bell visible ≤ 1 min (SC-001,
30 s poll).
**Constraints**: Principle XVII off = absent on every surface; FR-022a no dependency on bell rows;
FR-010 append-only records, erasure only through an audited Command, not via the admin panel.
**Scale/Scope**: hundreds of staff per instance; one publish writes ≤ N recipient rows + N bell rows
in one transaction.

## Constitution Check

*Gate evaluated before research and re-checked after design against the constitution's principle
texts (I, IX, XI, XIII, XVI, XVII, Documentation Requirements, Development Workflow gates) and
AGENTS.md's summary for the rest. Verdict: **PASS**, no violation to justify.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | PASS | New module owns its tables, routes, i18n, docs, tests; cross-module only through ports (`adminNotificationRecordPort`, `adminUserReadPort`, `adminRolePort`, `settingsReadPort`, `requireAdmin*`) declared in `dependencies`; no foreign table written (bell rows go through the bell's port). |
| II API-first | PASS | Zod schemas in `packages/contracts/src/staff-announcements.ts` first (T-tasks order); bell port change additive. |
| III TDD (NN) | PASS | Every phase lists failing tests first; every FR maps to a test (tasks.md § FR→test). |
| IV YAGNI / deps | PASS | No new dependency; linkify is ~20 lines; no queue, no event, no published port. |
| V/VI/VIII | PASS | TS everywhere; names per `check:naming`; English artefacts; Polish only in `pl.json` and the PL docs page. |
| VII SEO | N/A | No storefront surface. |
| IX UI reuse | PASS | admin-kit list page, table, confirm dialog, multi-combobox, switch, stat tiles. One net-new component, `AnnouncementBody` (plain text → paragraphs + safe links): admin-kit has no text-with-links renderer (`CommentThread` renders bodies as plain text; `ReferenceField`'s autolink is an editor option, not a reader), and a Markdown/HTML renderer would interpret markup the spec forbids (A-7). Kept module-local; promote to admin-kit when a second reader needs it. After review, `useFocusFirstInvalid` moved from the `tasks` module to admin-kit, so both modules use one copy. |
| X Queues | N/A | No long-running work (R-3 notes the threshold for moving delivery to a job). |
| XI Tenancy (NN) | PASS | Platform-wide staff records, `@GlobalEntity()` like the bell (A-11, R-18). No "no-organization" path is created for tenant data. |
| XII Channels (NN) | N/A | No channel-scoped content. |
| XIII Command Bus (NN) | PASS | Eight Commands incl. read and acknowledge (R-8); names-only audit state with sentinel test. |
| XIV Extensibility | N/A | No "add a field" requirement. |
| XV Core / overlay | PASS | Core module; no overlay; bell change is the owner's additive change. |
| XVI Palette | PASS | Three actions covering the landing and both sidebar destinations; the two management actions carry `staff_announcements:manage`; `open-my-announcements` carries none because its surface is gated by sign-in only (precedent `mfa:open-security`), so it never advertises a 403. |
| XVII Toggleable (NN) | PASS | Own activation setting, default **off** (FR-022); routes via `ctx.routes`; admin surfaces from the enabled-set; bell entries hidden while off via `source_module_id` (R-7); bell is a binding dependency, so "bell off" is refused/cascaded by the platform (R-2); off-state tests for both axes. |

## Architecture

- **Module**: `packages/modules/staff_announcements` (new), id `staff_announcements`, dependencies
  `admin_notifications`, `admin_roles`, `admin_users`, `auth`, `settings`; ships **switched off**
  (activation default `false`, FR-022).
- **Tables**: `staff_announcements`, `staff_announcement_audience_entries` (kind + ref, FR-002a),
  `staff_announcement_recipients` (one row per recipient = the read record; nulled + `erased_at` on
  erasure) — `data-model.md`.
- **Writes**: eight Commands — create / update / delete (draft), publish, withdraw, recipient.open,
  recipient.acknowledge, recipient.erase_for_admin_user (declared erasure; no trigger ships in v1,
  FR-010).
- **Routes**: management + report under `/api/v1/admin/staff-announcements` (`manage`; report
  through a separable `requireAdminAny` gate), recipient side under `/api/v1/admin/my-announcements`
  (signed-in only) — `contracts/admin-api.md`.
- **UI**: list, editor, detail, report, *My announcements* list and page; two sidebar rows, three
  palette actions — `contracts/admin-ui.md`.
- **Bell integration**: publish → `recordWithin` per recipient (`admin_user` audience,
  `sourceModuleId`, translatable title, `linkPath /my-announcements/:id`); open from the list →
  `markReadBySubjectWithin`; withdraw / erase → `removeBySubjectWithin`; feed hides rows whose
  `source_module_id` is not effectively present — `contracts/bell-port.md`.
- **Read / ack**: `POST …/open` sets `first_read_at` once; `POST …/acknowledge` sets
  `acknowledged_at` once; bell clicks and mark-all-read never write announcement data.

## Project Structure

### Documentation (this feature)

```text
specs/212-staff-announcements/
├── spec.md
├── plan.md               # this file
├── research.md           # R-1 … R-18
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── admin-api.md
│   ├── admin-ui.md
│   ├── bell-port.md      # foreign-module change: admin_notifications
│   └── module-manifest.md
├── checklists/
└── tasks.md
```

### Source Code (repository root)

```text
packages/contracts/src/
├── staff-announcements.ts               # new: schemas, codes, constants
├── staff-announcements.test.ts          # new
├── admin-notifications.ts               # +sourceModuleId, +2 port methods
├── admin-actions.ts                     # +Megaphone
├── errors.ts                            # +6 STAFF_ANNOUNCEMENT_* codes
└── index.ts                             # re-export

packages/modules/staff_announcements/    # new package
├── package.json, tsconfig*.json, vitest.config.ts, tailwind.css, README.md, CHANGELOG.md, LICENSE
├── i18n/{en,pl}.json
├── docs/staff-announcements.md
└── src/
    ├── manifest.ts
    ├── migrations/{index.ts, <stamp>_staff_announcements_init.ts}
    ├── test-support/index.ts
    ├── backend/
    │   ├── index.ts                     # registerModule, entities
    │   ├── manifest.test.ts
    │   ├── entities/{staff-announcement,staff-announcement-audience-entry,staff-announcement-recipient}.entity.ts
    │   ├── domain/{audience,report}.ts (+ .test.ts)   # limits live in contracts
    │   ├── commands/{create,update,delete,publish,withdraw,open,acknowledge,erase-recipient}.command.ts
    │   ├── services/{announcement-service,inbox-service,report-service,erasure-service,audit-state}.ts
    │   └── routes/{routes.manage,routes.report,routes.inbox}.ts
    └── admin/
        ├── index.ts (+ index.test.ts)
        ├── api.ts
        ├── components/{AnnouncementBody,AudiencePicker,StatusBadge,ReportTotals}.tsx
        └── pages/{StaffAnnouncementsPage,StaffAnnouncementEditorPage,StaffAnnouncementDetailPage,
                   StaffAnnouncementReportPage,MyAnnouncementsPage,MyAnnouncementPage}.tsx

packages/modules/admin_notifications/    # foreign-module change (owner: admin_notifications)
├── src/migrations/<stamp>_admin_notifications_source_module.ts
├── src/backend/entities/admin-notification.entity.ts
├── src/backend/services/{admin-notification-service.ts, admin-notification-port.ts}
├── src/backend/{index.ts, routes.admin.ts}
└── CHANGELOG via changeset

admin/src/lib/admin-actions/icon-map.ts  # +Megaphone
admin/test/modules/staff_announcements/{editor,list,announcement-body,my-announcement,
                                       my-announcements,report,detail}.test.tsx
admin/package.json, backend/package.json # +workspace dependency
backend/src/*.generated.ts, backend/src/db/*.generated.ts, admin/src/modules.generated.ts  # regenerated
backend/test/
├── contract/staff_announcements/{admin-api,permissions,palette-actions}.test.ts
├── integration/staff_announcements/{fixtures.ts,publish-delivery,read-acknowledge,report,
│                                    acknowledgement-default,inbox,lifecycle,erasure,off-state}.test.ts
├── integration/admin_notifications/{source-module-presence,subject-methods}.test.ts
├── perf/staff_announcements/report-500.perf.test.ts
└── fixtures/openapi-baseline.json       # regenerated
docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/staff-announcements.md
docs/translation-cache/pl/packages--modules--staff_announcements--docs--staff-announcements.md.json
.changeset/212-staff-announcements.md
```

**Structure Decision**: one new module package plus an additive change to the bell module and the
contracts package; no change to `admin-shell` and no change to `packages/modules/settings`.

## Complexity Tracking

No constitution violation and no new dependency. Two choices that widen the change beyond the new
module, recorded for review:

| Choice | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| Bell `source_module_id` + presence filter (R-7) | FR-022 "no announcement entries in bells" while off, restored on re-enable; no hook may run on deactivation | parsing `kind` prefixes is false for existing kinds; leaving entries visible breaks XVII (NN) |
| Two `*Within` methods on the bell port (R-6) | withdrawal "without a trace" and erasure must remove bell rows in the same transaction | writing the bell's table from this module breaks Principle I and `check:module-boundary` R2 |

## Resolved product decisions (analyze session 2026-12-14, spec.md)

Every observation raised before analyze is settled in the spec; the plan builds to these rulings.

1. **Bell switch (FR-022a, R-2) — decided.** With announcements on, switching the bell off is
   refused, naming `staff_announcements`; switching announcements on is refused while the bell is
   off; switching the bell back on does not switch announcements on. All three are the platform's
   standard refusals for a binding dependency.
2. **Erasure trigger (FR-010, R-10) — decided: no trigger in v1.** The erasure Command is declared
   (`erasureActions`, `ctx.erasureGrant`) and exercised by tests only; no admin-panel action and no
   shell command ships. A trigger is added with the deferred retention decision (FR-015b).
3. **Erased but still employed (FR-015b, R-10) — decided.** Erasure severs the link: the person no
   longer sees those announcements (list, bell, page answers "not available"); nothing is recorded.
4. **Audit log (FR-015b, R-8) — decided.** Read and acknowledge stay audited Commands; the platform
   audit log keeps those entries under its own retention; the docs say so (FR-023).
5. **"Frozen" withdrawn report (FR-017, R-9)** — figures and states frozen via
   `inactive_at_withdrawal`; names live; erasure still applies after withdrawal.
6. **Authorship (FR-015)** — never grants access; report access = `staff_announcements:manage`.
7. **Acknowledgement default (FR-012, R-12)** — declared by this module, edited on the Settings
   screen, absent while the module is off.
8. **Withdrawn vs. stale acknowledge** — open → 404 "not available"; acknowledge → 409
   `STAFF_ANNOUNCEMENT_WITHDRAWN`.
9. **Limits** — title ≤ 200, body ≤ 20 000 characters (contracts constants).
10. **Activation default (FR-022, R-17) — decided: off**, also on upgrade (no stored value resolves
    to the manifest default `false`).

## Follow-ups (out of scope)

- **Other bell writers and `sourceModuleId` (R-7)**: only this module passes `sourceModuleId`; the
  other modules writing bell entries (`tasks`, `crm`, `organizations`, `quote_requests`, …) still
  leave their entries visible while they are switched off. Converting them is a separate change.
- **Erasure trigger**: added with the retention decision (FR-015b).

## Risks and open technical decisions

- **Large audiences**: publish writes 2×N rows in one transaction. Fine for hundreds; if an instance
  has thousands of staff, move bell delivery to a BullMQ job keyed by announcement id (Principle X).
  Integration test publishes to 500 to keep the cost visible.
- **`check:action-route-permissions` on the permission-less action**: `open-my-announcements`
  declares no code against a `requireAdmin()` route; the walk should agree (bare guard, literal
  path). If it does not, add `entryApiRoute` rather than a ledger entry.
- **Inventory scanner and `requireAdminAny` constant**: the report route writes the array literally
  (the scanner fails on an argument it cannot resolve); the admin layer uses the exported constant
  spread, a shape the scanner reads.
- **Bell presence filter cost**: one extra `= any(text[])` predicate on an already filtered,
  per-admin query; no new index needed for it.
- **Unread state hidden while off**: `markAllRead` skips hidden rows by design; verify the bell's
  unread badge does not count them (tested).
- **Module off by default in tests**: every contract/integration file switches the module on in
  its setup (`backend/test/integration/staff_announcements/fixtures.ts`, T027a), or it gets 503s;
  checks that read only *present* modules (palette, permission inventory's grantable set) see the
  module only when a test switches it on.
- **Generated artefacts**: composition, manifest index, entities and migration registries, admin
  module registry, docs sidebar, package manifests and lockfile must be regenerated in the same MR
  (AGENTS.md trap 5).

## Handoff

Analyze findings and owner rulings H1–H4 are applied. Next: the product-owner confirms analyze is
clean on this revision; then implement in the builder blocks of `tasks.md`.
