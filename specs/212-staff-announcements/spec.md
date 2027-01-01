# Feature Specification: Staff announcements with read confirmation

**Feature Branch**: `feat/212-staff-announcements`
**Created**: 2026-12-14
**Status**: Accepted with notes 2026-12-16 (product-owner, against `5aa314c490`); clarified, planned, analysed
**Input**: A change of pricing policy or of an internal procedure has to reach every member of
staff it concerns (for example every sales representative), and the manager who announced it has
to know who has read it. Staff can already receive in-app notifications in the admin bell with a
per-person read state; what is missing is an announcement a person writes by hand, addressed to
everyone or to roles or teams, optionally requiring an explicit "I have read it", and a report
showing who has read or acknowledged it and who has not.

## Owner rulings *(binding)*

- **2026-12-14** — Whether an announcement requires an explicit "I have read it" acknowledgement
  MUST be configurable in the admin panel. *Where* the setting lives was settled in clarify session
  2026-12-14: a per-announcement switch pre-filled from a platform default in Settings (FR-012).

## Clarifications

### Session 2026-12-14

- Q: Where does the acknowledgement setting live (FR-012)? → A: **B** — a per-announcement switch,
  pre-filled from a platform-wide default the operator sets in Settings; the default lives in the
  settings module; the switch is locked after publication.
- Q: Is the recipient list frozen at publication (A-3)? → A: Confirmed — resolved once at
  publication; later role changes do not add or remove recipients.
- Q: Can a published announcement be edited (A-4)? → A: Confirmed — no; a correction is a
  withdrawal plus a new announcement.
- Q: What counts as "read" (A-5)? → A: Confirmed — opening the full announcement; the bell's
  "mark all as read" does not count.
- **Deferred to customer — non-blocking for plan, design must accommodate** (FR-002): recipient
  kinds — teams/groups, everyone + roles, or individual staff. Plan builds to **everyone + roles**;
  the design must let another recipient kind (individual staff, groups) be added later without
  migrating existing announcements.
- **Deferred to customer — non-blocking for plan, design must accommodate** (FR-015a): who besides
  the author may view the read report. Plan builds to **the author plus anyone holding the "manage
  announcements" permission** (consistent with A-9); the design must keep a separate "view
  announcement reports" permission possible.
- **Deferred to customer — non-blocking for plan, design must accommodate** (FR-015b): retention
  of read records. Plan builds to **kept as long as the announcement exists**; a single person's
  records are removed only through the audited erasure path.
- Q: What happens to announcements when the admin notification bell module is switched off (A-6)?
  → A: Announcements require the bell module. With the bell off, announcements are unavailable
  too — the dependency fails closed and the feature behaves as not installed (as FR-022). Keeping
  announcements usable without the bell (own list + unread badge in navigation) is a non-goal for
  now and may be relaxed later; the design must allow that without data migration.
- Q: What do recipients see after an announcement is withdrawn? → A: **A** — it disappears from
  their bell and their list without a trace; no notice is sent; the report stays viewable, frozen,
  for those with report access.
- Q: Can a published or withdrawn announcement ever be deleted? → A: **A** — never through the
  admin panel; only one person's records can be erased, via the audited erasure path. Superseded if
  the customer later chooses a fixed retention period (FR-015b, deferred).
- Q: After one recipient's records are erased, what does the report show? → A: **B** — the row
  stays, anonymised as "former staff member", without dates; it counts in "recipients" and not in
  "outstanding".
- Q: How do deactivated or deleted recipients count in the report totals? → A: **A** — they count
  in "recipients" and have their own "no longer active" figure, so read + outstanding + no longer
  active (unread) = recipients.
- Q: Does an author who loses the "manage announcements" permission keep access to their own
  reports? → A: **B** — no; report access needs the permission at the time of viewing.
- Q: What is the factory value of the Settings acknowledgement default? → A: **Off**.
- Q: Are the derived rules confirmed — a changed default affects only announcements created
  afterwards and drafts keep their own switch; several roles = every active member of any of them;
  announcement data independent of the bell's records? → A: All confirmed.
- Q: In which report total does an erased ("former staff member") row count? → A: **B** — always
  in "no longer active", whether or not the person is still employed, so the four-figure rule
  holds. Re-opening by a still-employed erased person records nothing new.
- Q: Are the totals rules confirmed — acknowledged + outstanding + no longer active = recipients
  for announcements requiring acknowledgement; a deactivated recipient whose read (or
  acknowledgement) was recorded before leaving counts in "read" (or "acknowledged"), not in "no
  longer active"? → A: Both confirmed.

### Session 2026-12-14 (analyze)

Rulings on questions raised by `speckit.analyze` against the plan:

- Q: Who may start the erasure of one staff member's announcement records? → A: **C** — no one in
  v1. The erasure itself is part of the feature (audited, the only removal path — FR-010), but no
  way to start it ships in v1: neither an admin-panel action nor a shell command. When and by whom
  it is started is decided together with the deferred retention question (FR-015b).
- Q: After a still-employed person's records are erased, do they still see those announcements?
  → A: **A** — no. Erasure removes their link to those announcements: they disappear from the
  person's list and bell, and opening one shows "not available". Nothing is recorded (FR-015b).
- Q: May the platform audit log keep who read or acknowledged what, and when, after erasure? →
  A: **A** — yes. Erasure covers this feature's own records; the platform audit log keeps its
  entries under its own retention, as for every existing erasure. The documentation says so
  (FR-015b, FR-023).
- Q: Is the feature switched on or off by default? → A: **B** — off. It ships switched off,
  including on instances that upgrade; the operator switches it on in the platform's modules
  screen, which refuses while the admin notification bell is off (FR-022, FR-022a).
- Recorded with the rulings (no owner choice needed): a withdrawn report is "frozen" in its
  figures and states, not in names, and erasure still applies to it (FR-017); the acknowledgement
  default is part of this feature and is managed on the Settings screen (FR-012); limits are 200
  characters for the title and 20,000 for the body; using "I have read it" counts as opening
  (FR-009); the report narrows to "outstanding" (FR-014); erasure does not remove authorship
  (FR-015b); with the feature on, switching the bell off is refused rather than taking the
  feature with it (FR-022a).

## User Scenarios & Testing *(mandatory)*

The motivating example throughout: a sales manager publishes a pricing-policy change to the
"sales representative" role and needs to know which representatives have taken it in.

### User Story 1 — Publish an announcement that reaches the right people (Priority: P1)

A sales manager opens the Announcements screen in the admin panel, writes a title and a body,
chooses the recipients (everyone, or one or more roles), and publishes. Every recipient sees the
announcement in their admin notification bell.

**Why this priority**: Without delivery there is nothing to report on. This alone already replaces
"send an e-mail and hope".

**Independent Test**: Publish an announcement to one role; sign in as a member of that role and as
a member of another role; only the first sees it in the bell.

**Acceptance Scenarios**:

1. **Given** an announcement published to the role "sales representative", **When** a sales
   representative signs in to the admin panel, **Then** they see the announcement in their bell
   as unread.
2. **Given** the same announcement, **When** a staff member who does not hold that role signs in,
   **Then** the announcement is not in their bell and they cannot open it.
3. **Given** an announcement published to "everyone", **When** any active staff member signs in,
   **Then** they see it in their bell, whatever their role and whatever permissions it grants.
4. **Given** a draft announcement, **When** it has not been published, **Then** no one but people
   allowed to manage announcements can see it, and nothing appears in any bell.
5. **Given** a staff member without permission to manage announcements, **When** they try to open
   the Announcements management screen, **Then** they are refused.

---

### User Story 2 — Read and acknowledge an announcement (Priority: P1)

A recipient opens the announcement from the bell, reads it, and — when the announcement requires
it — confirms with "I have read it". The system records when they first opened it and, where
required, when they acknowledged it.

**Why this priority**: The read record is the whole point of the feature; it is what the report
is built from.

**Independent Test**: As a recipient, open an announcement from the bell; confirm the read date
is recorded. For an announcement requiring acknowledgement, confirm it stays "not acknowledged"
until the button is used.

**Acceptance Scenarios**:

1. **Given** an unread announcement in a recipient's bell, **When** the recipient opens it,
   **Then** its full content is shown, the bell shows it as read, and the date and time of first
   opening is recorded for that recipient.
2. **Given** an announcement that requires acknowledgement, **When** the recipient has opened it
   but not acknowledged it, **Then** it is recorded as read but not acknowledged, and the
   recipient is shown the "I have read it" action.
3. **Given** the recipient uses "I have read it", **When** the action completes, **Then** the
   acknowledgement date and time is recorded, the action is no longer offered, and the
   announcement shows that it was acknowledged and when.
4. **Given** an announcement that does not require acknowledgement, **When** the recipient opens
   it, **Then** no "I have read it" action is offered and opening alone counts as read.
5. **Given** a recipient who has already opened an announcement, **When** they open it again,
   **Then** the recorded first-read date does not change.
6. **Given** a recipient uses the bell's "mark all as read", **When** an announcement is among the
   unread entries, **Then** the announcement is **not** recorded as read for the report (see
   FR-009).

---

### User Story 3 — See who has read it and who has not (Priority: P1)

The author opens the read report of a published announcement and sees, per recipient, the read
date and (where required) the acknowledgement date, and a list of people who have not read or not
acknowledged it yet.

**Why this priority**: This is the manager's actual question — "did the change reach the team?".

**Independent Test**: Publish to a role of three people; have one open it, one acknowledge it;
open the report and check each row and the counts.

**Acceptance Scenarios**:

1. **Given** a sales representative has opened an announcement, **When** the author opens its
   report, **Then** they see the read date next to that person.
2. **Given** some recipients have not opened the announcement, **When** the author opens the
   report, **Then** they see the list of people who have not read it yet.
3. **Given** an announcement requiring acknowledgement, **When** the author opens the report,
   **Then** each recipient is shown as one of: not read, read but not acknowledged, acknowledged —
   with the corresponding dates — and the author can narrow the list to those still outstanding.
4. **Given** any published announcement, **When** the report is opened, **Then** it shows totals:
   recipients, read, acknowledged (when required), outstanding and no longer active, and the totals
   add up as stated in FR-014.
5. **Given** a staff member without report access (FR-015a), **When** they try to open a report,
   **Then** they are refused.
6. **Given** the author of an announcement has since lost the "manage announcements" permission,
   **When** they try to open its report, **Then** they are refused (FR-015).
7. **Given** two recipients of whom one is deactivated before opening the announcement, **When**
   the report is opened, **Then** "recipients" is 2, "no longer active" is 1, "outstanding" counts
   only the active one, and the deactivated person's row is marked no longer active.

---

### User Story 4 — Choose whether acknowledgement is required (Priority: P2)

When composing an announcement, the author decides whether recipients must explicitly confirm
"I have read it". Per the owner ruling, this is configurable in the admin panel: each announcement
has its own switch, pre-filled from a platform default the operator sets in Settings (FR-012).

**Why this priority**: A pricing-policy change needs proof of acknowledgement; a minor notice does
not. Both must be possible, but delivery and the read report (US1–US3) are useful without it.

**Independent Test**: Publish one announcement with acknowledgement required and one without;
verify US2 scenarios 2–4 and US3 scenario 3 for each.

**Acceptance Scenarios**:

1. **Given** the platform default in Settings is "acknowledgement required", **When** the author
   starts a new announcement, **Then** its acknowledgement switch is on; with the default off, the
   switch is off. Either way the author can change it before publishing.
2. **Given** an announcement has been published, **When** anyone tries to change whether it
   requires acknowledgement, **Then** the change is refused (see FR-016).
3. **Given** existing drafts and published announcements, **When** the operator changes the
   platform default in Settings, **Then** only announcements created afterwards are pre-filled
   with the new value; existing drafts keep their own switch and published ones are unaffected.

---

### User Story 5 — Find past announcements addressed to me (Priority: P2)

A recipient can list the announcements addressed to them — including ones that have dropped out of
the bell — see which they have not read or not acknowledged, and open any of them.

**Why this priority**: The bell is a short, rolling feed; an announcement about a procedure must
stay findable after newer notifications push it out.

**Independent Test**: Publish more notifications than the bell keeps; confirm the announcement is
still listed and openable from the recipient's announcement list, with its read state.

**Acceptance Scenarios**:

1. **Given** a recipient with several announcements, **When** they open their announcement list,
   **Then** they see every published, non-withdrawn announcement addressed to them, newest first,
   with its read/acknowledged state.
2. **Given** an announcement still unread or unacknowledged by its recipient, **When** the bell's
   own housekeeping would otherwise drop older entries, **Then** the announcement remains
   reachable by that recipient from their list.

---

### User Story 6 — Manage the announcement lifecycle (Priority: P3)

An author can save a draft, publish it, and withdraw a published announcement that is wrong or no
longer valid. People allowed to manage announcements see a list of all announcements with their
status and progress.

**Why this priority**: Needed for a tidy daily workflow but not for the core promise.

**Independent Test**: Create a draft, publish it, withdraw it; check bells, recipient lists and the
report at each step.

**Acceptance Scenarios**:

1. **Given** a draft, **When** the author edits and saves it, **Then** the changes are kept and
   nothing is delivered.
2. **Given** a published announcement, **When** the author withdraws it, **Then** it disappears
   from recipients' bells and announcement lists without a trace and without any notice to them,
   the acknowledgement action is no longer available, and the report stays viewable to those with
   report access, frozen as it was at withdrawal and marked withdrawn (FR-017 defines "frozen").
3. **Given** the announcements list, **When** a manager opens it, **Then** each announcement shows
   its title, author, status (draft / published / withdrawn), publication date, recipients summary
   and read progress (e.g. "12 of 15 read").
4. **Given** a published or withdrawn announcement, **When** anyone looks for a way to delete it
   in the admin panel, **Then** none is offered and a direct attempt is refused (FR-018).

---

### Edge Cases

- **Author is also a recipient** (e.g. publishes to "everyone"): they are a recipient like anyone
  else; writing or publishing does not count as reading.
- **Staff member joins the role after publication**: they do not receive the announcement (the
  recipient list is fixed at publication — Assumption A-3).
- **Staff member leaves the role after publication**: they remain a recipient and stay in the
  report.
- **Recipient deactivated or deleted after publication**: they no longer see anything (they cannot
  sign in), stay in the report marked as no longer active, keep any read or acknowledgement dates
  recorded before, still count in "recipients", and — if they had not read (or acknowledged, where
  required) — count in "no longer active" instead of "outstanding" (FR-014). Subject to erasure
  under FR-015b.
- **One recipient's records erased** (audited erasure path; no way to start it ships in v1 —
  FR-010): their row stays in the report, anonymised as "former staff member", without dates; it
  counts in "recipients" and always in "no longer active", even if the person is still employed. A
  still-employed person no longer sees those announcements at all: they are gone from their list
  and bell, and opening one shows "not available"; nothing is recorded (FR-015b).
- **Erasure after withdrawal**: still applies; the withdrawn report's row is anonymised like any
  other (FR-017).
- **Author loses the "manage announcements" permission**: they lose access to the management
  screens and to the reports of their own announcements (FR-015); the announcements themselves are
  unaffected and stay manageable by others with the permission (A-9).
- **Role with no active members at publication**: publishing is allowed but the author is warned
  that the announcement currently reaches no one; the report shows zero recipients.
- **Selected role is deleted after publication**: the recipient list is unaffected; the report
  still names the role as it was.
- **Recipient lacks the permission that the bell requires for platform-wide broadcasts**: they
  still receive announcements addressed to them (FR-005).
- **Recipient opens the announcement on two devices at once**: one read record, the earliest date
  kept.
- **Acknowledge after withdrawal** (stale screen): refused with a message that the announcement was
  withdrawn; nothing recorded.
- **Announcements feature switched off by the operator**: it behaves as absent — no screens, no bell
  entries for announcements, no API; nothing is deleted, and switching it back on restores
  announcements, recipients and read records exactly.
- **Admin notification bell switched off**: while announcements are on, switching the bell off is
  refused, naming announcements; the operator switches announcements off first. Switching
  announcements on is refused while the bell is off. Switching the bell back on does not switch
  announcements on by itself; once the operator switches them on again, everything is restored,
  read records included (FR-022a).
- **Upgrade of an existing instance**: the feature arrives switched off; nothing appears in any
  sidebar, palette or bell until the operator switches it on (FR-022).
- **Empty title or body**: publishing is refused with a field-level message; drafts may be
  incomplete.
- **Very long title or body**: the title is accepted up to 200 characters and the body up to
  20,000 characters; longer input is refused with a field-level message. The bell shows the title
  only; the full body is shown when the announcement is opened.

## Requirements *(mandatory)*

### Functional Requirements

**Authoring and delivery**

- **FR-001**: Staff allowed to manage announcements MUST be able to create an announcement with a
  title, a body, a recipient selection and the acknowledgement option (FR-012), save it as a
  draft, and publish it.
- **FR-002**: The recipient selection MUST offer "everyone" (every active staff account) and one or
  more admin roles; a selection of several roles reaches every active member of any of them.
  *Deferred to customer — non-blocking for plan, design must accommodate:* the source asks for
  "roles / teams", but the platform has no staff team or group concept today — only admin roles
  (one per staff account). Whether the customer needs teams/groups or individual staff members as
  well is open. **The plan builds to everyone + roles.**
- **FR-002a**: The recipient selection MUST be stored so that another recipient kind (individual
  staff members, staff groups) can be added later without migrating or reinterpreting existing
  announcements, their recipient lists or their reports.
- **FR-003**: On publication the system MUST resolve the recipient selection into a fixed list of
  individual staff members and deliver the announcement to each of them.
- **FR-004**: A published announcement MUST appear in each recipient's admin notification bell,
  unread, with its title, and opening it from the bell MUST show the full announcement.
- **FR-005**: A recipient MUST see an announcement addressed to them regardless of the permissions
  their role grants; no permission is needed to read or acknowledge one's own announcements.
- **FR-006**: A staff member who is not a recipient MUST NOT be able to see, open or acknowledge
  the announcement (except people allowed to manage announcements, who see it in the management
  screens without becoming recipients).

**Reading and acknowledging**

- **FR-007**: The system MUST record, per recipient, the date and time they first opened the
  announcement. Re-opening MUST NOT change it.
- **FR-008**: For an announcement requiring acknowledgement, the recipient MUST be offered an
  explicit "I have read it" action; using it MUST record the acknowledgement date and time. The
  action MUST be available only once and only to a recipient of a published, non-withdrawn
  announcement.
- **FR-009**: Only opening the announcement itself (from the bell or from the recipient's list)
  MUST count as reading it. Bulk actions in the bell ("mark all as read") MUST NOT record a read
  for an announcement. (Whether the bulk action also leaves the announcement's bell entry unread is
  a presentation choice for the plan; it does not affect the report.) Using "I have read it" counts
  as opening: if no first-read date is recorded yet, the acknowledgement records it too.
- **FR-010**: Read and acknowledgement records MUST be append-only from the users' point of view:
  no one — recipient, author or administrator — can edit or delete an individual record through
  the admin panel. The only removal is an erasure that meets the retention or legal obligation
  decided under FR-015b (constitution: erasure Commands), which is itself audited. **In v1 no way
  to start an erasure ships** — neither an admin-panel action nor a shell command; the erasure is
  part of the feature so that a trigger can be added later without redesign. When and by whom it
  is started is decided together with the deferred retention question (FR-015b).
- **FR-011**: A recipient MUST be able to list the announcements addressed to them (published, not
  withdrawn), newest first, with their own read/acknowledged state, and open any of them —
  independently of whether the bell still shows it.

**Acknowledgement configuration (owner ruling 2026-12-14)**

- **FR-012**: Whether an announcement requires acknowledgement MUST be set per announcement by a
  switch on the announcement form. A new announcement's switch MUST be pre-filled from a
  platform-wide "acknowledgement required by default" setting that the operator manages on the
  Settings screen. The setting is part of this feature: while the feature is switched off it is
  read-only (served disabled, not editable), per the platform settings contract (FR-022). The
  default MUST ship switched **off**.
  Changing the default MUST affect only announcements created afterwards; existing drafts keep
  their own switch. The switch MUST be locked once the announcement is published
  (FR-016).

**Read report**

- **FR-013**: For every published (or withdrawn) announcement the system MUST provide a read report
  listing every recipient with: name, the role they held at publication, read date (or "not
  read"), and — when acknowledgement is required — acknowledgement date (or "not acknowledged").
- **FR-014**: The report MUST show totals — recipients, read, acknowledged (where required),
  outstanding and no longer active — and MUST let the viewer narrow the list to the outstanding
  recipients (as defined below; people who are no longer active stay in the full list, marked).
  "Outstanding" counts active recipients who
  have not yet read it (or, where acknowledgement is required, not yet acknowledged it); "no longer
  active" counts deactivated or deleted recipients who had not done so before leaving, plus every
  row anonymised by erasure (FR-015b). A deactivated recipient whose read (or acknowledgement) was
  recorded before leaving counts in "read" (or "acknowledged"), not in "no longer active". For an
  announcement without acknowledgement: read + outstanding + no longer active = recipients; with
  acknowledgement: acknowledged + outstanding + no longer active = recipients.
- **FR-015**: The report MUST be available to the announcement's author only while the author
  holds report access (FR-015a) at the time of viewing; an author who has lost it is refused like
  anyone else. Authorship alone never grants access.
- **FR-015a**: Besides the author, the report MUST be available to anyone holding the "manage
  announcements" permission (consistent with A-9). The report is a per-employee log of personal
  data, so access to it MUST be checked as its own permission decision, kept separable from
  managing announcements, so that a dedicated "view announcement reports" permission can be
  introduced without redesign. *Deferred to customer — non-blocking for plan, design must
  accommodate:* whether the customer wants a narrower audience (author only, or a separate
  permission). **The plan builds to author + "manage announcements".**
- **FR-015b**: Read and acknowledgement records MUST be kept for as long as their announcement
  exists. A single person's records MAY be removed only through the audited erasure path (FR-010;
  no trigger ships in v1). Erasure covers all of that person's records in this feature at once:
  their read and acknowledgement dates, the role recorded at publication, and their link to each
  announcement they received.
  After erasure, that person's report row MUST remain, anonymised as "former staff member" and
  without dates; it counts in "recipients" and always in "no longer active" (never in "read",
  "acknowledged" or "outstanding"), whether or not the person is still employed. A still-employed
  person whose records were erased MUST no longer see those announcements: they disappear from
  the person's list and bell, opening one shows "not available", and nothing is recorded.
  Erasure does **not** remove: who authored, published or withdrew an announcement (business
  records of the announcement itself), and the platform audit log's entries of reads and
  acknowledgements, which stay under the audit log's own retention, as for every existing
  erasure in the platform.
  *Deferred to customer — non-blocking for plan,
  design must accommodate:* whether a fixed retention period with automatic removal is required.
  **The plan builds to "kept as long as the announcement"**; the design must not preclude a later
  retention period.

**Lifecycle**

- **FR-016**: Once published, an announcement's title, body, recipient selection and
  acknowledgement requirement MUST NOT be editable; to correct it, the author withdraws it and
  publishes a new one (Assumption A-4).
- **FR-017**: Staff allowed to manage announcements MUST be able to withdraw a published
  announcement. Withdrawal MUST remove it from recipients' bells and lists without a trace (no
  notice is sent to recipients), stop new reads and acknowledgements, and keep the report viewable
  to those with report access, marked withdrawn and frozen. "Frozen" means the totals and each
  row's state stay as they were at withdrawal: a recipient deactivated or deleted afterwards does
  not move a figure. Names are shown as they are now, and a later erasure (FR-015b) still
  anonymises the person's row.
- **FR-018**: Staff allowed to manage announcements MUST see a list of all announcements with
  title, author, status, publication date, recipient summary and read progress, and MUST be able
  to delete a draft. Published or withdrawn announcements MUST NOT be deletable through the admin
  panel at all; the only removal is erasing one person's records (FR-015b). If the customer later
  chooses a fixed retention period (FR-015b, deferred), that rule supersedes this one.

**Platform conventions**

- **FR-019**: Managing announcements MUST be gated by permission codes that appear on the admin
  roles screen; the announcements screens MUST be reachable from the command palette and the
  admin navigation.
- **FR-020**: Creating, editing a draft, publishing, withdrawing and deleting announcements MUST be
  audited (who, when, what changed).
- **FR-021**: Every user-facing string of the feature (screens, bell labels, messages, the
  "I have read it" action, report columns) MUST ship in Polish and English. The announcement's own
  title and body are shown exactly as the author wrote them.
- **FR-022**: The feature MUST be an operator-toggleable module: when switched off it behaves as if
  never installed (no screens, no API, no announcement entries in bells) and nothing is deleted;
  switching it on again restores everything, read records included. The feature MUST ship
  switched **off**, including on existing instances that upgrade; the operator switches it on in
  the platform's modules screen.
- **FR-022a**: The feature MUST require the admin notification bell module, and MUST never be
  available while the bell is off. Switching the feature on MUST be refused while the bell is off;
  while the feature is on, switching the bell off MUST be refused with a message naming
  announcements, so the operator switches announcements off first. Switching the bell back on
  does not switch announcements on by itself; when the operator switches them on again,
  everything is restored, read records included. Announcement data MUST NOT depend on
  the bell's own records for anything the report or the recipient's list needs, so that this
  dependency can later be relaxed without data migration (A-6).
- **FR-023**: The feature MUST have an end-user documentation page (English and Polish) describing
  authoring, recipients, acknowledgement, the report and who can see what, switching the feature
  on (it ships off) and its dependency on the bell, and what an erasure removes and what it does
  not (authorship, and the platform audit log under its own retention — FR-015b).

### Key Entities

- **Announcement**: a message authored in the admin panel. Title, body, author, status (draft,
  published, withdrawn), recipient selection as chosen (everyone / roles in v1; open to further kinds — FR-002a), whether acknowledgement
  is required, created / published / withdrawn dates.
- **Announcement recipient**: one staff member an announcement was delivered to, fixed at
  publication. Links the announcement and the staff member; keeps the role they held at
  publication for the report.
- **Read record**: per recipient — first-opened date and time, acknowledgement date and time
  (when required). Personal data: it is a per-employee activity log.
- **Acknowledgement default**: the operator's platform-wide choice, kept in Settings, of whether a
  new announcement's acknowledgement switch starts on or off (FR-012). It pre-fills; it never
  overrides an announcement's own switch.
- **Existing — Admin notification**: the bell entry each recipient receives; the announcement
  reuses the bell for delivery rather than introducing a second inbox.
- **Existing — Staff account and admin role**: who can be a recipient and how recipients are
  selected.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A recipient sees a newly published announcement in their bell within 1 minute of
  publication, or at their next sign-in, whichever comes first.
- **SC-002**: An author can compose and publish an announcement to a role in under 2 minutes.
- **SC-003**: An author can answer "who has not read it yet?" from the report in under 30 seconds,
  without exporting data or asking an administrator.
- **SC-004**: For an announcement with 500 recipients, the report opens in under 2 seconds.
- **SC-005**: 100% of recipients who opened the announcement appear in the report with a read
  date (except rows anonymised by erasure under FR-015b); no one who did not open it (including via "mark all as read") appears as read.
- **SC-006**: No staff member who is neither a recipient nor allowed to manage announcements can
  open an announcement, and no one without report access (FR-015, FR-015a) can open its report —
  recipients included (A-10); verified for every role in the test matrix.

## Assumptions

- **A-1 Staff only.** Recipients are staff accounts of the admin panel. Communication to
  customers (storefront buyers) is out of scope.
- **A-2 "Everyone"** means every active staff account at the moment of publication, including
  accounts with no role assigned. Inactive or deleted accounts are never recipients.
- **A-3 Fixed recipient list.** Recipients are resolved once, at publication. People who join a
  selected role later do not receive it; people who leave it stay recipients. This keeps the
  report's denominator stable. *(Confirmed 2026-12-14.)*
- **A-4 No editing after publication.** A published announcement is immutable; corrections are a
  withdrawal plus a new announcement, so a read record always refers to the text that was read.
  *(Confirmed 2026-12-14.)*
- **A-5 Read = opened.** "Read" means the recipient opened the full announcement, not that the
  bell entry was cleared in bulk (FR-009). *(Confirmed 2026-12-14.)*
- **A-6 Announcements require the admin notification bell.** The feature reuses the existing bell
  for delivery and is never available while the bell is off — the dependency fails closed and
  the feature behaves as not installed (FR-022a). With announcements on, the bell cannot be
  switched off until announcements are switched off first. *(Confirmed 2026-12-14; operator
  experience settled in the analyze session 2026-12-14.)*
- **A-7 Body format.** The body is plain text with paragraphs and clickable links; no attachments,
  images or rich formatting in v1.
- **A-8 Single language.** The author writes the announcement in one language; there is no
  per-language variant of an announcement.
- **A-9 Who may author.** Anyone holding the "manage announcements" permission may author,
  publish and withdraw any announcement, not only their own. Sales managers get it through their
  role.
- **A-10 Recipients see only the announcement**, not the recipient list or the report.
- **A-11 Staff are platform-wide.** Staff accounts and roles are not tied to a customer
  Organization; announcements are platform-wide records, like the existing bell.

## Out of Scope

- Communication to customers / storefront buyers.
- E-mail, push or SMS delivery of announcements (bell and admin panel only).
- Scheduled publication, expiry dates and automatic reminders to people who have not read.
- Exporting the report (CSV/PDF).
- Comments or replies on an announcement.
- Translating an announcement into several languages.
- Staff teams/groups and picking individual staff members as recipients (FR-002, deferred to the
  customer; the design keeps them addable — FR-002a).
- A way to start an erasure of one person's records (admin-panel action or shell command) in v1;
  decided together with the deferred retention question (FR-010, FR-015b).
- Using announcements while the admin notification bell is switched off (own list plus an unread
  badge in navigation). A non-goal for now that may be relaxed later (A-6, FR-022a).

## Dependencies

- Admin notification bell — delivery and the per-person read indicator in the top navigation; a
  hard dependency (A-6, FR-022a).
- Admin roles and staff accounts — recipient selection and the permission codes.
- Settings — holds the platform-wide acknowledgement default (FR-012).
