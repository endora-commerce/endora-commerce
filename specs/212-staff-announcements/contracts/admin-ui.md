# Contract: Admin UI — staff announcements

**Owner**: `staff_announcements`, layer `packages/modules/staff_announcements/src/admin/`
(exported as `./admin`, every screen a dynamic-import factory — precedent
`packages/modules/tasks/src/admin/index.ts`). Built from `@endora-commerce/admin-kit` primitives
(Principle IX) and held to `.claude/skills/ux-laws/SKILL.md`. Every string from the module bundle
`i18n/{en,pl}.json` (FR-021); the announcement's own title and body are shown as written.

---

## 1. Contributions (`src/admin/index.ts`)

| Kind | Path / target | Gate | Notes |
| --- | --- | --- | --- |
| route (index) | `/staff-announcements` | `staff_announcements:manage` | `StaffAnnouncementsPage` |
| route | `/staff-announcements/new` | manage | `StaffAnnouncementEditorPage` (create) |
| route | `/staff-announcements/:id` | manage | `StaffAnnouncementEditorPage` (draft) or `StaffAnnouncementDetailPage` (published/withdrawn), chosen by status |
| route | `/staff-announcements/:id/report` | `REPORT_ACCESS_PERMISSIONS` (= `['staff_announcements:manage']`) | `StaffAnnouncementReportPage` |
| route | `/my-announcements` | none (signed-in) | `MyAnnouncementsPage` |
| route | `/my-announcements/:id` | none | `MyAnnouncementPage` — the bell's `linkPath` |
| nav | `/staff-announcements` | manage | section `messaging`, icon `Megaphone`, label `nav.manage.label` |
| nav | `/my-announcements` | none | section `main`, icon `Inbox`, label `nav.mine.label` |

Static routes are declared before `/:id`. While the module is off, the shell renders none of them
(resolved from the effective enabled-set, Principle XVII).

## 2. Palette actions (manifest `actions`, Principle XVI)

| id | targetRoute | requiredPermission | icon | weight |
| --- | --- | --- | --- | --- |
| `open-staff-announcements` | `/staff-announcements` | `staff_announcements:manage` | `Megaphone` | 620 |
| `new-staff-announcement` | `/staff-announcements/new` | `staff_announcements:manage` | `Megaphone` | 621 |
| `open-my-announcements` | `/my-announcements` | — | `Inbox` | 622 |

`labelKey` / `descriptionKey` / `keywordsKey` relative to the module namespace
(`actions.openStaffAnnouncements.label`, …); English `keywords`: `announcement`, `announcements`,
`notice`, `broadcast`, `staff`, `read receipt`, `acknowledge`. Polish search words in the bundle
under `keywordsKey`.

## 3. Screens

### 3.1 `StaffAnnouncementsPage` — `/staff-announcements` (US6 AS-3)

List page (admin-kit list-page + `ResponsiveTable`): columns title, author, status badge
(draft/published/withdrawn — labels from the bundle, never raw codes), publication date, recipients
summary ("Everyone" or role names, "+n"), progress ("12 of 15 read"; "· 9 acknowledged" when
required). Status filter tabs. Primary action *New announcement*. Empty state with that action.
Row click → `/staff-announcements/:id`. No delete control for published/withdrawn rows (US6 AS-4).

### 3.2 `StaffAnnouncementEditorPage` — create / edit draft (US1, US4)

- Fields: title (counter, max 200), body (textarea, counter, max 20 000, plain-text hint:
  "Paragraphs and links only"), recipients (radio *Everyone* / *Selected roles* + role multi-select
  from `/audience-options`, each option showing its active member count), *Require "I have read
  it"* switch.
- New: the switch's initial value comes from `GET /form-defaults` (US4 AS-1); the switch stays
  editable until publication.
- Actions: *Save draft* (create/PATCH with `expectedVersion`), *Publish* (opens a confirm dialog
  naming the recipient count from `/audience-options`; when it is 0 the dialog warns "This
  announcement currently reaches no one" and still allows publishing — edge case), *Delete draft*
  (confirm dialog). One save path; unsaved-changes guard (admin-kit `unsaved-changes`).
- Publish refusal `STAFF_ANNOUNCEMENT_INCOMPLETE` maps `details.fields` to field-level messages and
  focuses the first invalid field; `STAFF_ANNOUNCEMENT_VERSION_CONFLICT` offers reload.

### 3.3 `StaffAnnouncementDetailPage` — published / withdrawn (US6)

Read-only: title, body (`AnnouncementBody`), recipients with snapshotted role names, acknowledgement
requirement, author, published/withdrawn dates and by whom. Status badge; a withdrawn announcement
shows a *Withdrawn* notice. Actions: *View report* (shown only when the viewer holds report access —
`isVisible`/`hasPermission` on `REPORT_ACCESS_PERMISSIONS`), *Withdraw* (published only; confirm
dialog: "Recipients will no longer see it. This cannot be undone."). No edit, no delete (FR-016,
FR-018).

### 3.4 `StaffAnnouncementReportPage` — `/staff-announcements/:id/report` (US3)

- Header: title, status (withdrawn report marked *Withdrawn — frozen*), publication date.
- Totals as stat tiles: Recipients, Read, Acknowledged (only when required), Outstanding, No longer
  active.
- Filter toggle *All* / *Outstanding* (server `filter`), default *All*; "who has not read it yet" is
  one click (SC-003).
- Table: name ("Former staff member" for erased rows, no dates), role at publication, state badge
  (Not read / Read / Read, not acknowledged / Acknowledged / Former staff member), "No longer active"
  marker, read date, acknowledgement date (column only when required). Dates in the viewer's locale.
- 403 → the shell's standard refusal (US3 AS-5, AS-6).

### 3.5 `MyAnnouncementsPage` — `/my-announcements` (US5)

List of the caller's published, non-withdrawn announcements, newest first: title, publication date,
state (Unread / Read / Acknowledgement needed / Acknowledged). Filter *All* / *Unread* /
*Needs acknowledgement*. Empty state ("No announcements for you yet"). Row → `/my-announcements/:id`.

### 3.6 `MyAnnouncementPage` — `/my-announcements/:id` (US2)

- On mount: `POST /my-announcements/:id/open` (once per mount; a StrictMode double effect must not
  matter — the endpoint is idempotent). Shows title, author, publication date, body.
- When `requiresAcknowledgement` and not acknowledged: a primary *I have read it* button (US2 AS-2);
  after success it is replaced by "Acknowledged on <date>" (AS-3). Not offered when not required
  (AS-4).
- 404 → "This announcement is not available" (withdrawn, not a recipient, or erased — one message,
  no distinction). 409 `STAFF_ANNOUNCEMENT_WITHDRAWN` on acknowledge → "This announcement was
  withdrawn" and the button disappears.

### 3.7 `AnnouncementBody` (component)

Plain text → paragraphs (blank line), `<br>` for single newlines, `http://` / `https://` tokens →
`<a target="_blank" rel="noopener noreferrer">`; never `dangerouslySetInnerHTML` (R-15).

## 4. Bell

No shell change. The bell shows the entry's `titleMessage` (`notifications.published.title`: en
"Announcement: {title}", pl "Ogłoszenie: {title}") and navigates to `/my-announcements/<id>` on click.

## 5. Accessibility and states

Every screen: loading skeleton, empty state, error state with retry, keyboard-reachable actions,
confirm dialogs focus-trapped (admin-kit `confirm-dialog`), status conveyed by text not colour only,
WCAG 2.2 AA (ux-laws skill).
