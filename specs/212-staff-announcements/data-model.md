# Data model: Staff announcements with read confirmation

**Feature**: `specs/212-staff-announcements/` | **Date**: 2026-12-14

Owner of every table below unless marked otherwise: module `staff_announcements`
(`packages/modules/staff_announcements`). All entities are `@GlobalEntity()` (research R-18). The
first migration is scaffolded with
`pnpm --filter backend run migration:new -- --module staff_announcements --name init` — no number is
picked (`specs/conventions/module-migrations.md`). No foreign key leaves the module: admin users and
roles are referenced by id only (the bell's tables do the same), so erasure can null a reference and
FR-022a holds.

---

## 1. `StaffAnnouncement` — table `staff_announcements`

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | uuid | no | `randomUUID()` | PK |
| `title` | varchar(200) | no | `''` | plain text, trimmed; may be empty only while `draft` |
| `body` | text | no | `''` | plain text, ≤ 20 000 chars (validated in contracts); may be empty only while `draft` |
| `status` | varchar(16) | no | `'draft'` | `draft` \| `published` \| `withdrawn`; check constraint on the three values |
| `requires_acknowledgement` | boolean | no | — | set at creation from the setting when the request omits it (FR-012); locked after publish |
| `author_admin_user_id` | uuid | no | — | the creator, shown as "author" |
| `recipient_count` | integer | yes | null | set at publish; the list's denominator |
| `published_at` | timestamptz | yes | null | |
| `published_by_admin_user_id` | uuid | yes | null | |
| `withdrawn_at` | timestamptz | yes | null | |
| `withdrawn_by_admin_user_id` | uuid | yes | null | |
| `version` | integer | no | 1 | optimistic concurrency (R-14); +1 on every write to the row |
| `created_at` | timestamptz | no | now | |
| `updated_at` | timestamptz | no | now | |

Indexes: `(status, published_at desc)`, `(created_at desc, id desc)` (management list cursor).

Check constraints:
- `status in ('draft','published','withdrawn')`;
- `status = 'draft' or (published_at is not null and recipient_count is not null)`;
- `status <> 'withdrawn' or withdrawn_at is not null`.

### State transitions

```text
          create            publish (title, body, audience non-empty)          withdraw
 (none) ─────────► draft ──────────────────────────────────────────► published ─────────► withdrawn
                    │  ▲ update (title, body, audience, requiresAck)                (terminal)
                    │  └─┘
                    └── delete (row and its audience entries removed)
```

- `update`, `delete`, `publish` only from `draft` → else 409 `STAFF_ANNOUNCEMENT_NOT_DRAFT` (FR-016,
  FR-018).
- `withdraw` only from `published` → else 409 `STAFF_ANNOUNCEMENT_NOT_PUBLISHED`.
- No transition removes a published or withdrawn row (FR-018). There is no un-withdraw (A-4).

---

## 2. `StaffAnnouncementAudienceEntry` — table `staff_announcement_audience_entries`

The recipient selection as the author chose it (FR-002, FR-002a, research R-11).

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | uuid | no | PK |
| `announcement_id` | uuid | no | FK → `staff_announcements.id` **on delete cascade** (a deleted draft takes its entries) |
| `kind` | varchar(32) | no | v1: `everyone`, `role`. **No** check constraint: a new kind is code, not schema |
| `ref_id` | uuid | yes | `role` → the role id; `everyone` → null |
| `label_snapshot` | varchar(255) | yes | the role name; refreshed by the publish Command, then frozen (edge case "role deleted after publication") |
| `position` | smallint | no | the author's order |

Index: `(announcement_id, position)`.

Validation (contracts, `staffAnnouncementAudienceSchema`): a list of 0..50 entries; `everyone` may
not be combined with any other entry; no duplicate `(kind, refId)`; `role.refId` is a uuid. Publish
additionally requires ≥ 1 entry and that every `role` id still exists (`adminRolePort.getById`), else
422 `STAFF_ANNOUNCEMENT_INCOMPLETE` with `details.fields.audience`.

---

## 3. `StaffAnnouncementRecipient` — table `staff_announcement_recipients`

One row per staff member the announcement was delivered to, fixed at publication (FR-003, A-3),
carrying that person's read record (FR-007, FR-008). The spec's *Announcement recipient* and *Read
record* are one row: a recipient has at most one first-read and one acknowledgement, and one row
keeps the report to one indexed read (research R-9).

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | uuid | no | PK |
| `announcement_id` | uuid | no | FK → `staff_announcements.id` (no cascade: published rows are never deleted; drafts have no recipients) |
| `admin_user_id` | uuid | yes | the recipient; **null only after erasure** |
| `role_id_at_publication` | uuid | yes | the recipient's `adminRoleId` at publish (null: no role, or erased) |
| `role_name_at_publication` | varchar(255) | yes | that role's name at publish |
| `first_read_at` | timestamptz | yes | set once by `open` (or by `acknowledge` when still null) |
| `acknowledged_at` | timestamptz | yes | set once by `acknowledge` |
| `inactive_at_withdrawal` | boolean | yes | set for every row by `withdraw`: was the account inactive/deleted then (frozen report, R-9) |
| `erased_at` | timestamptz | yes | set by the erasure Command |
| `created_at` | timestamptz | no | the publish time |

Indexes:
- unique partial `(announcement_id, admin_user_id) where admin_user_id is not null`;
- `(admin_user_id, created_at desc)` — *My announcements* (FR-011);
- `(announcement_id)` — report and progress.

Check constraints:
- `acknowledged_at is null or first_read_at is not null`;
- `erased_at is null or (admin_user_id is null and first_read_at is null and acknowledged_at is null
  and role_id_at_publication is null and role_name_at_publication is null)`;
- `erased_at is not null or admin_user_id is not null`.

### Write rules (append-only from the users' side, FR-010)

| Writer (Command) | Columns it may set | Guard |
| --- | --- | --- |
| `publish` | inserts rows | announcement `draft`, locked |
| `recipient.open` | `first_read_at` where null | announcement `published`; row of the caller; not erased |
| `recipient.acknowledge` | `acknowledged_at` where null (+ `first_read_at` where null) | `requires_acknowledgement`; `published`; row of the caller; not erased |
| `withdraw` | `inactive_at_withdrawal` | announcement `published`, locked |
| `recipient.erase_for_admin_user` | nulls the personal columns, sets `erased_at` | declared erasure; no trigger in v1 (tests run it through the bus) |

No route updates or deletes a recipient row otherwise; there is no admin-panel write to these rows.

### Derived per-row report state (research R-9)

```text
erased        → state 'former'           (counts: recipients, noLongerActive)
done          → state 'read' | 'acknowledged'
                (done = first_read_at  when !requires_acknowledgement
                        acknowledged_at when  requires_acknowledgement)
!done, active → state 'not_read' | 'read_not_acknowledged'   (counts: outstanding)
!done, !active→ same state + noLongerActive flag              (counts: noLongerActive)

active = published: live account status = 'active' and deletedAt = null and the account resolves
         withdrawn: inactive_at_withdrawal = false
```

Totals: `recipients`, `read`, `acknowledged` (only when required), `outstanding`, `noLongerActive`;
invariant `done + outstanding + noLongerActive = recipients`.

---

## 4. Settings (declared in the module manifest, stored by `settings`)

| Code | Type | Scope | Default | Meaning |
| --- | --- | --- | --- | --- |
| `staff_announcements.enabled` | boolean | platform-wide | `false` | the module's activation control (Principle XVII); off on fresh and upgraded instances |
| `staff_announcements.acknowledgement_required_default` | boolean | platform-wide | `false` | pre-fills a new announcement's switch (FR-012) |

Group: `staff_announcements` ("Staff announcements").

---

## 5. Changes to `admin_notifications` (owner: `admin_notifications`, a foreign-module change)

New migration in `packages/modules/admin_notifications/src/migrations/`
(`migration:new -- --module admin_notifications --name source_module`):

| Change | Detail |
| --- | --- |
| `admin_notifications.source_module_id` | `varchar(64) null` — the writer's module id; rows with a value are shown only while that module is effectively present (R-7) |
| index `admin_notifications (subject_type, subject_id)` | for `removeBySubjectWithin` / `markReadBySubjectWithin` (R-6) |
| index `admin_notifications (target_admin_user_id, subject_type)` | for the erasure call (all of one person's entries of a subject type) |

Entity: `AdminNotification.sourceModuleId?: string | null` (`admin-notification.entity.ts`).
Nothing is back-filled; existing rows keep `null` and are shown exactly as before.

---

## 6. Audit (Principle XIII; `specs/conventions/audit-state.md`)

| Action | objectType / objectId | before / after (names-only) |
| --- | --- | --- |
| `staff_announcement.create` | `staff_announcement` / id | null / `{ status, requiresAcknowledgement, audienceKinds, audienceCount, titleLength, bodyLength, version }` |
| `staff_announcement.update` | same | `{ …same keys }` / `{ …, changedFields }` |
| `staff_announcement.delete` | same | `{ status, version }` / null |
| `staff_announcement.publish` | same | `{ status, version }` / `{ status, publishedAt, recipientCount, requiresAcknowledgement, audienceKinds, roleIds, version }` |
| `staff_announcement.withdraw` | same | `{ status }` / `{ status, withdrawnAt, version }` |
| `staff_announcement.recipient.open` | same | null / `{ firstReadAt }` (`skipAudit` on a re-open) |
| `staff_announcement.recipient.acknowledge` | same | null / `{ firstReadAt, acknowledgedAt }` (`skipAudit` when already acknowledged) |
| `staff_announcement.recipient.erase_for_admin_user` | `admin_user` / admin id | null / `{ erasedRecipientRows, removedBellEntries }` (`skipAudit` when 0 rows) |

`STAFF_ANNOUNCEMENTS_AUDIT_KEYS` lists every key above; titles, bodies, names and role names are
never recorded (sentinel test, `audit-state.md` §6).

---

## 7. Test support

`packages/modules/staff_announcements/src/test-support/index.ts` exports
`volatileTables = ['staff_announcement_recipients', 'staff_announcement_audience_entries',
'staff_announcements']` (precedent `packages/modules/organizations/src/test-support/index.ts`), and
the package exports `./test-support`.
