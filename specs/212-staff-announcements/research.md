# Research: Staff announcements with read confirmation

**Feature**: `specs/212-staff-announcements/` | **Date**: 2026-12-14

Every decision is written as decision → rationale → alternatives rejected. Paths are real and were
read while planning. Nothing here is left `NEEDS CLARIFICATION`; the product questions raised by
analyze are settled by the owner's rulings of 2026-12-14 (spec.md, analyze session) and listed in
`plan.md` § *Resolved product decisions*.

---

## R-1 A new module `staff_announcements`, not an extension of the bell

**Decision**: A new module package `packages/modules/staff_announcements`
(`@endora-commerce/mod-staff-announcements`, module id `staff_announcements`), owning the
announcement aggregate, its recipients, its permission, its two settings, its admin screens and its
erasure. The bell module (`packages/modules/admin_notifications`) stays the delivery channel and
gains a small, additive capability (R-6, R-7).

**Rationale**: FR-022 asks for an operator-toggleable feature that, when off, behaves as never
installed while the bell keeps working; Principle XVII gives exactly one activation control per
module, so the feature needs its own module. FR-022a asks that announcement data not depend on bell
records, so the aggregate cannot live in `admin_notifications` tables. Ownership (a manager-authored
aggregate with a per-employee log) and failure isolation (the bell is written by several other modules)
both point the same way.

**Alternatives rejected**:
- *Extend `admin_notifications`*: one activation control for two capabilities, so FR-022 (bell on,
  announcements off) is unbuildable; the bell's 50-per-audience pruning and its "read" semantics
  (mark-all-read) are the opposite of what FR-009/FR-011 need.
- *Module id `announcements`*: `packages/cms-components/src/components/AnnouncementBar.tsx` is a
  storefront "announcement bar"; an unqualified id would read as the storefront feature in
  `/platform/modules`, the role matrix and the docs sidebar.

---

## R-2 The bell is a binding dependency; "bell off" is a state the platform refuses

**Decision**: `staff_announcements` lists `admin_notifications` in manifest `dependencies` (binding),
together with `admin_roles`, `admin_users`, `auth` and `settings` (every port it resolves,
`module-composition.md` item 4). No hand-written `isPresent('admin_notifications')` gate.

**Rationale**: `packages/platform/src/lifecycle/commands/activation.commands.ts` refuses switching a
module off while a present module depends on it (`MODULE_DEPENDENTS_PRESENT`, `details.blockedBy`)
and refuses switching a module on while a dependency is absent (`MODULE_DEPENDENCIES_ABSENT`); the
CLI `module:disable admin_notifications --cascade` disables dependents first
(`packages/platform/src/lifecycle/commands/disable.ts`). So "bell off, announcements on" is never a
resting state, which is what FR-022a and A-6 ("the dependency fails closed") require. When the bell
is off, announcements is off and behaves as FR-022 says — by the platform, not by a module guard.
The publish/withdraw/erase Commands resolve `adminNotificationRecordPort` through `lazyPort`, so even
inside the refresh window a call answers the 503 `MODULE_DISABLED` envelope instead of
half-executing.

**Alternatives rejected**:
- *`nonBindingDependencies` kind `degrades-without`* (what `tasks` and `crm` do for the bell,
  `packages/modules/tasks/src/manifest.ts`): announcements would keep working without delivery,
  which the spec rules out for v1 (A-6).
- *`refuses-without`*: meant for a dependent that is non-deactivatable; ours is deactivatable, and a
  binding edge expresses "requires" in the one place the lifecycle reads.

**Consequence (decided, FR-022a as ruled 2026-12-14)**: with announcements on, switching the bell off
is refused, naming `staff_announcements` (the CLI `--cascade` disables dependents first);
switching announcements on is refused while the bell is off; switching the bell back on does not
switch announcements on. With the module shipping **off** (R-17), a fresh or upgraded instance
never blocks the bell until an operator deliberately switches announcements on — the binding edge
only bites once the feature is in use.

**Relaxing later (A-6)**: moving the edge to `nonBindingDependencies` (`degrades-without`) and adding
an own unread badge needs no data migration — the announcement data never reads bell rows (R-4).

---

## R-3 Delivery: one personal bell entry per recipient, written in the publish Command

**Decision**: At publication the Command resolves the recipients (R-5) and, in the same transaction,
calls `adminNotificationRecordPort.recordWithin(em, …)` once per recipient with
`audience: 'admin_user'`, `targetAdminUserId`, `kind: 'staff_announcements.published'`,
`subjectType: 'staff_announcement'`, `subjectId: <announcement id>`,
`linkPath: '/my-announcements/<id>'`, `title` = `Announcement: <title>` (English fallback sentence),
`titleMessage: { scope: 'staff_announcements', key: 'notifications.published.title', params: { title } }`,
`body: null`, and the new `sourceModuleId: 'staff_announcements'` (R-7).

**Rationale**:
- `audience: 'all_admins'` broadcasts are gated on `admin:read` in
  `packages/modules/admin_notifications/src/backend/routes.admin.ts` (`BROADCAST_READ_PERMISSION`), so
  a recipient without that code would not see them — FR-005 forbids that. Personal rows are read by
  every signed-in admin (issue #518).
- `recordWithin` persists into the caller's unit of work and commits or rolls back with the publish
  Command (`admin-notification-port.ts`, the `specs/165-task-management/` SC-004 precedent); `record`
  would flush 500 separate times and prune on every call.
- The title column is `varchar(255)`; the announcement title is capped at **200** characters, so the
  English prefix fits. The bell shows the title only; the body is shown on the announcement page
  (edge case "very long body").
- `titleMessage` gives the bell label in the reader's language (FR-021 "bell labels"); the author's
  title is a param and is shown exactly as written.
- SC-001 (≤ 1 minute): the bell polls every 30 s (`useAdminNotifications.ts`).

**Alternatives rejected**:
- *Broadcast row + reads bridge*: fails FR-005 for roles without `admin:read`, and "everyone" in the
  bell's sense is not the frozen recipient list.
- *Delivery by an EventBus subscriber after commit*: a second transaction, so a crash between them
  leaves recipients with no bell entry and nothing to retry; the co-transactional twin exists for
  exactly this.
- *A BullMQ job for large audiences*: 500 inserts in one transaction is well inside a request; a job
  is the move if a deployment reports thousands of staff (noted in plan risks).

---

## R-4 "Read" is recorded by the announcement module only, on an explicit open

**Decision**: The announcement page (`/my-announcements/:id`) calls
`POST /api/v1/admin/my-announcements/:id/open`. That Command sets
`staff_announcement_recipients.first_read_at` where it is null (FR-007) and returns the full
announcement and the caller's state. Nothing in the bell writes announcement data: the bell's click
handler (`NotificationBell.tsx`: `markRead(entry.id)` then `navigate(entry.linkPath)`) marks the
bell row read and navigates to the page, and the page's open call records the read. The bell's
`mark-all-read` touches only bell rows, so it never records a read (FR-009, US2 AS-6, SC-005).

**Presentation choice FR-009 leaves to the plan**: mark-all-read keeps its current behaviour (the
bell entry turns read); the announcement stays unread in *My announcements*, which is the list that
shows the reporting state. Opening an announcement from *My announcements* also marks its bell
entry read (R-6, `markReadBySubjectWithin`) so the two surfaces agree after a real open.

**Rationale**: zero admin-shell change; the definition of "read" lives in one module and one row;
FR-022a holds because the report and the list never read bell rows.

**Alternatives rejected**:
- *Infer read from the bell's `read_at`*: mark-all-read would count (violates FR-009) and the data
  would depend on bell records (violates FR-022a).
- *`GET` records the read*: a safe method with a side effect; prefetchers and retries would record
  reads nobody made.
- *Make mark-all-read skip announcement entries*: a bell-wide behaviour change for a presentation
  nicety the spec explicitly leaves open.

---

## R-5 Recipient resolution and the frozen list

**Decision**: Resolve at publication, inside the publish Command, through
`adminUserReadPort` (`packages/contracts/src/admin-users.ts`):
- `everyone` → `listAll({ activeOnly: true })`;
- `role` → `listByRoleId(roleId)` for each selected role;
then keep only `status === 'active' && deletedAt === null` (the port's `activeOnly` filters
`deletedAt` only, and `listByRoleId` filters nothing — `admin-user-ports.ts`), and deduplicate by id
(several roles = union, FR-002). Each recipient row snapshots the recipient's role at publication
(`role_id_at_publication`, `role_name_at_publication`, names from `adminRolePort.list()`), so a role
renamed or deleted later does not change the report (edge case). Names are **not** snapshotted: the
report reads them live through `adminUserReadPort.findByIds` (wide read, deleted accounts included).

**Rationale**: A-2/A-3/A-11; minimal duplication of personal data (the name stays in `admin_users`);
role snapshot is what FR-013 asks ("the role they held at publication"). Audience labels (the role
names as selected) are snapshotted on the audience entries at publication too.

**Alternatives rejected**: *new `adminUserReadPort.listActiveByRoleIds`* — an additive port method
for a filter we can apply over two existing methods; revisit if staff counts grow past a few
thousand. *Snapshot names* — a second copy of personal data that erasure must also scrub, for no
report benefit (soft-deleted admins still resolve).

---

## R-6 Withdrawal and erasure need two additive methods on the bell's port

**Decision**: Extend `AdminNotificationRecordPort<EM>` (`packages/contracts/src/admin-notifications.ts`)
with two co-transactional methods, implemented in
`packages/modules/admin_notifications/src/backend/services/admin-notification-port.ts` and the
service:

```ts
removeBySubjectWithin(em: EM, input: { subjectType: string; subjectId?: string; targetAdminUserId?: string; sourceModuleId: string; includeBroadcasts?: boolean }): Promise<number>;
markReadBySubjectWithin(em: EM, input: { subjectType: string; subjectId: string; targetAdminUserId: string; sourceModuleId: string }): Promise<number>;
```

`removeBySubjectWithin` refuses an input naming neither `subjectId` nor `targetAdminUserId` (it would
empty a whole subject type). Both methods reach only the caller's own entries
(`source_module_id = sourceModuleId`, required — 212 review F2: a subject type is not a namespace
another module cannot write into). `removeBySubjectWithin` deletes personal (`admin_user`) rows of
the subject — broadcast rows too only with `includeBroadcasts: true`, which this module never
passes, since it writes personal entries only — with their `admin_notification_reads`. Withdrawal calls it with `subjectId` (every recipient's entry
disappears "without a trace", FR-017); erasure calls it with `targetAdminUserId` (R-10). A new index
on `admin_notifications (subject_type, subject_id)` keeps both cheap.

**Rationale**: `module-composition.md` item 2a — extend the existing port rather than publish a
request-shaped one. `contract-surface.md`: interfaces a container binds are additive-only; adding
methods is compatible and needs a changeset. Delete rather than archive: a withdrawn announcement is
never restored, and an erased person's link to the announcement must not survive in the bell.

**Alternatives rejected**:
- *Archive (`archived_at`)*: keeps the person↔announcement link after erasure.
- *Announcements deletes bell rows itself*: writes another module's table (`check:module-boundary`
  R2, Principle I).
- *Leave bell entries and let the page 404*: violates FR-017 "disappears from their bell".

---

## R-7 Bell entries of a switched-off module are hidden: `source_module_id`

**Finding**: Nothing hides a bell entry whose writer is switched off today. `listForAdmin` and
`countUnreadForAdmin` in `admin-notification-service.ts` filter on audience and `archived_at` only,
and `backend/test/integration/tasks/off-state.test.ts` asserts nothing about the bell. No hook may
run on (de)activation (`module-composition.md` item 9), so entries cannot be archived at switch-off.

**Decision**: The bell gains a nullable `source_module_id varchar(64)` column (an
`admin_notifications` migration), an optional `sourceModuleId` on `RecordAdminNotificationInput`,
and a presence filter on every read and bulk write of the feed: list, unread count, `markRead`,
`markAllRead`:

```sql
and (n."source_module_id" is null or n."source_module_id" = any(?::text[]))
```

where the array is the effectively present module ids, computed per request from
`effectiveState.all()` (`@endora-commerce/platform/kernel`, precedent:
`packages/modules/admin_roles/src/backend/index.ts`). An unknown id (a hard-uninstalled module) is
not in the array, so its rows are hidden — fail closed. Existing rows and writers that do not pass
`sourceModuleId` keep today's behaviour exactly. `markAllRead` skipping hidden rows is what makes
"switching it back on restores everything" true for the unread state too.

**Rationale**: FR-022 "no announcement entries in bells" while off, restored on re-enable, with no
destructive step. Explicit column rather than parsing `kind`: kinds are not uniformly namespaced
(`crm.opportunity.assigned` vs. kinds without a module prefix).

**Alternatives rejected**:
- *Derive the owner from the `kind` prefix*: false for existing kinds, and a convention nothing
  enforces.
- *A contribution registry of subject types per module*: more machinery (registration, boot hook,
  enumeration filter) for the same answer.
- *Accept the leak*: FR-022 is explicit and Principle XVII is non-negotiable.

Back-filling `sourceModuleId` for the other writers is out of scope (noted as follow-up).

---

## R-8 Read and acknowledgement are Commands; audit state is names-only

**Decision**: `open` and `acknowledge` run as Commands on the Command Bus
(`staff_announcement.recipient.open`, `staff_announcement.recipient.acknowledge`), objectType
`staff_announcement`, objectId = announcement id, actor = the recipient from the ambient context.
`open` answers `skipAudit: true` when the first read was already recorded (re-open, FR-007) or the
caller's row is erased. Audit state holds ids, timestamps and booleans only
(`STAFF_ANNOUNCEMENTS_AUDIT_KEYS`). Every other write (create, update, delete, publish, withdraw,
erase) is a Command too (FR-020, Principle XIII). Title and body never enter audit state
(`audit-state.md` O-1 applied by choice even though the record is platform-global): `changedFields`
names them.

**Rationale**: Principle XIII (NN) covers creates/updates of domain records, and
`check:command-coverage --strict` fails a module write that runs no Command. The acknowledgement has
evidentiary weight; an audit entry is its natural witness.

**Consequence (decided, FR-015b as ruled 2026-12-14)**: the platform audit log holds one entry per
read and per acknowledgement, attributed to the reader, and keeps them under its own retention, as
for every existing erasure. The erasure Command (R-10) erases this module's records only. The
documentation page says so (FR-023). The open/acknowledge audit state carries no `recipientId`
(the actor and the announcement id already identify it; `data-model.md` §6).

**Alternative rejected**: *`skipAudit` on every read and acknowledgement* (as the bell treats its
read state, `command-coverage-ignore`) — keeps personal data in one erasable table, but silently
exempts a domain write from XIII; that trade is the PO's/owner's to make, not the plan's.

---

## R-9 Report computation and SC-004

**Decision**: `GET /api/v1/admin/staff-announcements/:id/report` reads the announcement and all its
recipient rows (one indexed query, `staff_announcement_recipients (announcement_id)`), resolves
current account state for the non-erased ids with **one** `adminUserReadPort.findByIds` call, and
computes rows and totals in memory with a pure function (`domain/report.ts`). The `filter`
(`all` | `outstanding`) narrows the rows server-side; totals are always for all rows.

Classification per row (FR-014, FR-015b, clarifications 2026-12-14):

| Row | `done` = read (no ack) / acknowledged (ack) | Counts in |
| --- | --- | --- |
| erased (`erased_at` set) | — | recipients, **no longer active** |
| not erased, `done` | yes | recipients, read/acknowledged |
| not erased, not done, account active | no | recipients, **outstanding** |
| not erased, not done, account inactive / deleted / unknown | no | recipients, **no longer active** |

"read" is also reported for acknowledgement-required announcements (rows with a first read, not
erased). Invariant tested: `done + outstanding + noLongerActive = recipients`.

**Withdrawn = frozen**: the withdraw Command stores, per recipient, `inactive_at_withdrawal` (the
account state at that moment, from one `findByIds`). A withdrawn report classifies by that column
instead of live state, and no read or acknowledgement can be recorded after withdrawal, so the report
is frozen as it was (US6 AS-2, FR-017). Names stay live (an erasure after withdrawal still
anonymises).

**SC-004**: two queries plus an in-memory pass over ≤ 500 rows; a perf test
(`backend/test/perf/staff_announcements/report-500.perf.test.ts`) seeds 500 recipients and asserts the
endpoint answers under 2 s on the test database. No pagination in v1 (the author must see the whole
outstanding list, SC-003).

**Alternatives rejected**: *SQL-side totals* — the activity state lives in another module, so the
totals cannot be one query without a cross-module join (`check:module-boundary`). *Snapshot names
at publication* — see R-5.

---

## R-10 Erasure: a declared erasure Command, with no trigger in v1

**Finding**: the four `erasureActions` in the tree (`forms`, `newsletter`, `organizations`,
`returns`) all hang off customer-account anonymisation (`customer_account.anonymized.v1`). There is
**no** admin-user erasure or anonymisation event (`packages/modules/admin_users/src` publishes none).
The owner ruled (2026-12-14, FR-010) that no trigger ships in v1.

**Decision**:
- Command `staff_announcement.recipient.erase_for_admin_user`, listed in the manifest's
  `erasureActions`, carrying `ctx.erasureGrant(…)` (precedent:
  `packages/modules/newsletter/src/backend/commands/erase-subscribers-for-account.command.ts`).
  objectType `admin_user`, objectId = the person's id; state = counts only.
- Effect, for every recipient row of that admin: `admin_user_id`, `first_read_at`,
  `acknowledged_at`, `role_id_at_publication`, `role_name_at_publication` set to null, `erased_at`
  set; then `adminNotificationRecordPort.removeBySubjectWithin(em, { subjectType:
  'staff_announcement', targetAdminUserId })` in the same transaction.
- Trigger: **none in v1** (FR-010). The Command and `services/erasure-service.ts` (which closes over
  the grant and runs the Command under a system scope) exist so a trigger — an event subscriber, a
  retention worker or an operator command — can be added with the deferred retention decision
  (FR-015b) without redesign. Tests run the Command through the composed bus.
- Not erased: authorship/publisher/withdrawer ids on the announcement, and the platform audit log
  (R-8). **Audit after erasure (owner ruling H3, analyze)**: the audit log keeps the person's
  `staff_announcement.recipient.open` / `.acknowledge` entries under the audit log's own retention;
  the erasure covers this module's recipient table only (`staff_announcement_recipients`) and their
  announcement bell entries, nothing in the audit log.

**Consequence (decided, FR-015b as ruled 2026-12-14)**: severing the link is what makes the row
anonymous; a still-employed person whose records were erased no longer sees those announcements:
they vanish from their list and bell, opening one answers 404 ("not available"), and nothing is
recorded.

**Alternatives rejected**: *Keep `admin_user_id` and anonymise only in presentation* — not an
erasure. *An admin-panel button or a shell command in v1* — FR-010 as ruled. *Automatic erasure on admin-user deletion* — admin users
are soft-deleted and no event exists; and the retention rule is deferred (FR-015b).

---

## R-11 Recipient selection storage (FR-002a)

**Decision**: A child table `staff_announcement_audience_entries (announcement_id, kind, ref_id,
label_snapshot, position)`. `kind` is `varchar(32)` with **no** database enum or check constraint;
v1 kinds are `everyone` (no `ref_id`) and `role` (`ref_id` = role id). The contract is a Zod
discriminated union on `kind`; adding `admin_user` or `staff_group` later is a new union member and
a new resolver, with no migration and no reinterpretation of stored rows. Recipients are always
individual staff rows, whatever kind selected them.

**Rationale**: FR-002a; rows are queryable (role summary in the list) and validated per row.

**Alternatives rejected**: *JSONB column on the announcement* — equally migration-free, but the list
screen's "recipients summary" and validation of each role id read better as rows, and a JSON blob
invites shape drift. *Boolean `to_everyone` + `role_ids uuid[]`* — every new kind is a migration.

---

## R-12 The acknowledgement default is this module's setting

**Decision**: The manifest declares `staff_announcements.acknowledgement_required_default`
(boolean, platform-wide, default `false`) in its own `settings` group, beside the activation control
`staff_announcements.enabled` (default `true`). It is stored and edited in the settings module's store
and generic Settings screen like every module-declared setting. The module reads it with
`settingsReadPort.get(code, null, z.boolean())` and serves it to the form through its own
`manage`-gated `GET /api/v1/admin/staff-announcements/form-defaults`. The server applies it when a
draft is created without an explicit value; a draft always stores its own value (US4 AS-3).

**Rationale**: `module-composition.md` item 6 (a module reads its own settings through
`settingsReadPort`); Principle XVII — a setting declared in `packages/modules/settings` would stay
visible and editable while announcements is off. The author may hold no `settings:read`, hence the
own route.

**Settled (FR-012 as amended 2026-12-14)**: the setting is part of this feature, managed on the
Settings screen, and read-only (served disabled, not editable) while the feature is off, per the
platform settings contract: the settings API serves an off module's group read-only
(`editable: false`, a write refused with `MODULE_SETTING_READ_ONLY`, the shared off-state harness).
The owner accepted the platform behaviour (212 review F4) over hiding the group.

**Alternative rejected**: *declare it in `packages/modules/settings/src/manifest.ts`* — violates XVII
off-state and couples a core module to a feature.

---

## R-13 Permissions and the separable report gate

**Decision**: One code, `staff_announcements:manage` ("Manage staff announcements and view their
read reports"). Management routes: `requireAdmin('staff_announcements:manage')`. The report route:
`requireAdminAny(['staff_announcements:manage'])`, written as a literal array in
`routes/routes.report.ts`, with the report screen's admin route gated by the exported constant
`REPORT_ACCESS_PERMISSIONS`. Introducing `staff_announcements:reports_read` later = adding the code to
that array, the manifest and the admin constant — no redesign (FR-015a). Authorship grants nothing
(FR-015): the check is the permission held at the time of the request, evaluated by the guard on
every call. Recipient routes (`/my-announcements*`) use the bare `requireAdmin()` (signed-in
administrator, FR-005), as the bell does.

**Alternatives rejected**: *Shipping a second code now* — the plan builds to "manage" per the
clarification; an unused grantable code would fail the permission inventory's
grantable ⇒ enforced direction anyway unless it gates something. *Author check in the handler* —
FR-015 says authorship never grants access.

---

## R-14 Optimistic concurrency and idempotency

**Decision**:
- Drafts carry `version` (integer). `PATCH`, `publish` and `DELETE` take `expectedVersion`; a stale
  one answers 409 `STAFF_ANNOUNCEMENT_VERSION_CONFLICT`. Publish and withdraw lock the announcement
  row (`em.lock(…, LockMode.PESSIMISTIC_WRITE)`) and re-check status, so two concurrent publishes
  produce one publication and one 409 `STAFF_ANNOUNCEMENT_NOT_DRAFT`.
- `open`: `update … set first_read_at = ? where id = ? and first_read_at is null` — two devices at once
  record one read; the earliest committed time is kept (edge case).
- `acknowledge`: idempotent — a second call answers 200 with the existing state, records nothing and
  writes no audit entry (FR-008 "only once"). Acknowledging sets `first_read_at` too when it is
  still null (an acknowledgement implies an open).
- A partial unique index `(announcement_id, admin_user_id) where admin_user_id is not null` makes a
  duplicate recipient impossible.

---

## R-15 Body format and limits

**Decision**: Title 1–200 characters, body 1–20 000 characters, both plain text, trimmed; drafts may
be empty (edge case), publish refuses an empty title, empty body or empty audience with 422
`STAFF_ANNOUNCEMENT_INCOMPLETE` and `details.fields` (field-level messages). The page renders the
body as text: paragraphs split on blank lines, line breaks kept, and `http(s)://` URLs turned into
`<a target="_blank" rel="noopener noreferrer">` by a module-local component
(`src/admin/components/AnnouncementBody.tsx`). No HTML or Markdown is ever interpreted (A-7).

**Alternatives rejected**: *Markdown or rich text* — out of scope (A-7) and a sanitisation surface;
*a new linkify dependency* — Principle IV; twenty lines of tokenising suffice.

---

## R-16 Admin surfaces

**Decision**:
- Routes (module `src/admin/index.ts`): `/staff-announcements` (index, manage),
  `/staff-announcements/new` (manage), `/staff-announcements/:id` (manage),
  `/staff-announcements/:id/report` (`REPORT_ACCESS_PERMISSIONS`), `/my-announcements` (no code),
  `/my-announcements/:id` (no code).
- Sidebar: *Staff announcements* in section `messaging` (manage); *My announcements* in section
  `main` (no code — every signed-in admin can be a recipient, US5).
- Palette (Principle XVI): `open-staff-announcements` → `/staff-announcements` (manage),
  `new-staff-announcement` → `/staff-announcements/new` (manage), `open-my-announcements` →
  `/my-announcements` (no code; precedent `mfa:open-security`).
- Icons: `Megaphone` is added to `KnownIconNameSchema` (`packages/contracts/src/admin-actions.ts`) and
  `admin/src/lib/admin-actions/icon-map.ts`; *My announcements* uses the existing `Inbox`.

**Rationale**: `module-admin-surfaces.md` (permission inventory, palette coverage — both sidebar
destinations and the landing route need an action, which these three provide).

---

## R-17 Activation default

**Decision (owner ruling 2026-12-14, FR-022)**: `activation: { settingCode:
'staff_announcements.enabled', default: false }` and the setting's `defaultValue: false` (precedent
`related_payers`). On upgrade no activation value is stored, so the effective state resolves to the
manifest default — off — and nothing appears in any sidebar, palette or bell (the Settings group is
served read-only, R-12) until the operator switches it on in `/platform/modules` (refused while the
bell is off, R-2). Off is non-destructive (no hooks, no deletes).

**Alternative rejected**: `default: true` (as `forms`, `tasks`, `crm`) — puts *My announcements* in
every admin's sidebar on upgrade; ruled out by the owner.

---

## R-18 Tenancy

**Decision**: All three entities are `@GlobalEntity()` (A-11: staff and roles are platform-wide, the
bell's entities are global — `admin-notification.entity.ts`). No `organizationId` anywhere, so no
merge participation (`module-composition.md` 2b) and no Principle XI path to design.

---

## R-19 The bell's unread cap and announcement entries

**Finding (212 review F3, verified 2026-12-15)**: `AdminNotificationService.record()` prunes the
recipient's personal entries beyond `maxUnreadPerAudience` (50) after every write. Pruning
**archives** (`archived_at = now()`); it does not delete. An announcement's bell entry, written by
`recordWithin` at publication, is therefore archived — and drops out of the bell's list and unread
count, which read `archived_at is null` — once 50 newer personal entries reach that person, from
any module, whether it was read or not. Checked against the composed bus: an entry pushed past the
cap by 51 later `record()` calls is still in `admin_notifications` with `archived_at` set;
`markReadBySubjectWithin` still marks it, and `removeBySubjectWithin` still deletes it, by
`subjectId` (withdrawal) and by `targetAdminUserId` (erasure) — neither method filters on
`archived_at`. So withdrawal and erasure leave no archived entry behind, and no fix is needed.

**Decision**: the cap stays as it is. The durable inbox of an announcement is *My announcements*
(R-4, US3), read from this module's recipient rows, which the cap never touches; the bell entry is
a pointer to it that the platform cap may archive. A recipient whose entry was archived still sees
the announcement — unread, and outstanding when it asks for acknowledgement — in *My
announcements*, and the report still counts them.

**Follow-up (upstream review of #2658)**: the cap ranks only the entries a reader could see now
(the R-7 presence filter), so while a module is off its hidden entries neither use up the cap nor
get archived by it; once the module is back they count again.

**Alternatives rejected**: *Exempt announcement entries from the cap* — changes the bell's bounded
growth contract for every module to serve one; *Re-raise an archived entry* — a second
notification for the same announcement, which FR-017's "without a new notification" spirit and the
bell's own model both argue against.
