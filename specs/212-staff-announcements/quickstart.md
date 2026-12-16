# Quickstart: Staff announcements — manual acceptance walk-through

**Feature**: `specs/212-staff-announcements/`. Run after the implementation; it walks the six user
stories end to end on a dev instance. Automated coverage is listed in `tasks.md`.

## 0. Set up

```bash
bash scripts/setup-worktree.sh            # in a fresh worktree
pnpm run build:packages
pnpm run dev:infra
pnpm run setup                            # db:fresh, then module:install --all (runs install hooks)
pnpm run dev
```

The feature ships **switched off**: first open *Platform → Modules* (`/platform/modules`) as a
platform admin and switch *Staff announcements* on. Before that, no sidebar row, palette action or
API exists for it, and its Settings group is read-only (served disabled, not editable), per the
platform settings contract.

Create four administrators (`pnpm --filter backend run cli admin_users create …`):
`manager@example.test` (role holding `staff_announcements:manage`), `rep1@` and `rep2@` (role
`sales_representative`, which holds **no** `admin:read`), `other@` (a third role).

## 1. US1 — publish to a role

1. As *manager*: ⌘K → "Staff announcements" → *New announcement*. The acknowledgement switch is
   **off** (factory default).
2. Title "Pricing policy change", body with a paragraph break and a `https://example.com` link,
   recipients *Selected roles* → *Sales representative* (shows "2 active members"). *Save draft*.
   Nobody's bell changes.
3. *Publish* → the dialog names 2 recipients → confirm.
4. As *rep1* (within 30 s): the bell shows "Announcement: Pricing policy change", unread.
   As *other*: nothing in the bell; `/my-announcements/<id>` answers "not available".

## 2. US2 — read and acknowledge

1. As *rep1*: click the bell entry → the page shows the full body with a clickable link; the bell
   entry is read.
2. As *rep2*: use *Mark all as read* in the bell, then open *My announcements*: the announcement is
   still **Unread** there.
3. Publish a second announcement with the switch **on**. As *rep1*: open it → *I have read it* is
   shown; click → "Acknowledged on …"; reload → no button.

## 3. US3 — report

1. As *manager*: open the first announcement → *View report*: Recipients 2, Read 1, Outstanding 1,
   No longer active 0; rep1 has a read date; *Outstanding* filter lists rep2 only.
2. Deactivate *rep2* in `/admin-users`; reload the report: Outstanding 0, No longer active 1, rep2
   marked "No longer active".
3. Remove `staff_announcements:manage` from manager's role; the report and the management screens
   refuse (403) although manager authored it.

## 4. US4 — default in Settings

1. In Settings → *Staff announcements*, switch *Require acknowledgement by default* on.
2. *New announcement* → switch is on. An older draft keeps its own value.

## 5. US5 — my list survives bell housekeeping

Trigger more than 50 personal notifications for *rep1* (e.g. assign 51 Tasks). The announcement is
gone from the bell but still listed and openable in *My announcements*.

## 6. US6 — lifecycle

1. Withdraw the first announcement: it disappears from rep1's bell and list; the report is marked
   *Withdrawn — frozen*; reactivating rep2 does not change its figures.
2. A published or withdrawn announcement offers no delete; `DELETE /api/v1/admin/staff-announcements/<id>?expectedVersion=<n>`
   answers 409.
3. Delete a draft: it is gone.

## 7. Erasure (FR-015b)

No way to start an erasure ships in v1 (FR-010). The erasure Command is covered by
`backend/test/integration/staff_announcements/erasure.test.ts` only.

## 8. Off state (FR-022, FR-022a)

1. `/platform/modules`: try to switch *Admin notifications* off while announcements is on: refused,
   naming `staff_announcements`.
2. Switch *Staff announcements* off. No sidebar rows, no palette actions, the Settings group
   read-only (served disabled, not editable),
   announcement entries gone from every bell (and from the unread count),
   `/api/v1/admin/staff-announcements` answers 503 `MODULE_DISABLED`. *Admin notifications* can now
   be switched off; switching announcements on while the bell is off is refused.
3. Switch the bell back on: announcements stay **off** (nothing switches them on by itself). Switch
   announcements on: everything returns, read records and unread bell entries included.
