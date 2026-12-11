# Feature Specification: New Quote Request from a Project and from an Organization

**Feature Branch**: `feat/207-quote-entry-points`
**Created**: 2026-12-09
**Status**: Accepted 2026-12-09 (product-owner, against `030a713d5f`); clarified, planned, analyze
clean the same day. Owner decisions of 2026-12-09 recorded (*Clarifications*, session 2026-12-09);
analyze defaults recorded for the owner's veto (*Clarifications*, analyze 2026-12-09). Manual
walk of `quickstart.md` done 2026-12-10, every step PASS (`quickstart-walk.md`); the owner's
decision on the contact preset is recorded (*Clarifications*, manual walk 2026-12-10).
**Input**: Finish the "create a quote" flow from the places a sales representative works. (1) A
*New quote request* action on the Project screen: the Quote Request is created already linked to
that Project. (2) A *New quote request* action on the Organization screen: the buyer (and the
payer, when unambiguous) is prefilled from that Organization. (3) The Tasks linked to a Quote
Request are visible on the Quote Request screen. Owner's acceptance: a draft saved from the
Project screen belongs to that Project; the form opened from the Organization screen has that
Organization as its buyer; a Task linked to the Quote Request shows on the Quote Request screen.

## Context

Measured on `origin/master` `8b4de619a5` (2026-12-09). Module paths are relative to
`packages/modules/`.

- **The create screen already takes everything an entry point needs.** `/quote-requests/new`
  reads `originType` + `originId`, `organizationId`, `customerAccountId` and `returnTo` from its
  query string (`quote_requests/src/admin/pages/RfqCreatePage.tsx:113-142`;
  `quote_requests/docs/quote_requests.md`, § create request, `:1775`). With `organizationId` it
  preselects the branch and presets the payer from the party candidates under the rules of
  `specs/199-quote-request-parties/` (payer preset only when unambiguous). The contact is preset
  only when the screen is opened with `customerAccountId`; opened with `organizationId` alone, the
  representative picks it. Both *Save* and
  *Create and share* send one create request carrying the origin (`RfqCreatePage.tsx:798`).
  After a create it returns to `returnTo` and hands the new id over as `createdDocument`
  (`:702-708`); only when a share is refused does it land on the new Quote Request instead,
  keeping `returnTo` for its Back link (`:715-720`).
- **An origin is a claim.** The create request's optional `origin: { type, id }` is validated for
  shape only and handed on, unread, on `rfq.created_by_admin.v1`
  (`quote_requests/src/backend/commands/quote-request-admin-commands.ts:697-707`). Today only
  `crm` answers an origin (`crm/src/backend/services/opportunity-origin-link-service.ts`): it
  checks that the named record exists, is of the same Organization as the document and is within
  the creating administrator's reach, links only then, and treats any other `type` as
  `not-ours`. Its screen tells the representative on return whether the link was made
  (`crm/src/admin/components/CreateFromOpportunity.tsx`, `CreatedDocumentNotice`).
- **Projects link Quote Requests already, by hand.** `projects/src/backend/services/link-service.ts`
  (`link(projectId, body, caller)`) links a record only if the Project is visible to the caller,
  the record is readable, the record's Organization is one of the Project's, and the record is in
  no other Project; it runs as the Command `projects.project.link_add` and emits
  `PROJECTS_EVENTS.RECORD_LINKED`. The route is gated `projects:write`
  (`projects/src/backend/routes/routes.links.ts`); the screen offers the picker only to a writer
  of that Project, while `quote_requests` is on, to a holder of `rfqs:handle`, and never on an
  internal Project (no Organization) (`projects/src/admin/components/LinkedRecords.tsx:115`).
  `projects` has no subscriber to `rfq.created_by_admin.v1` and no *New quote request* entry.
- **The Organization screen's Sales tab** is the zone `organization.detail.sales`; `crm` and
  `projects` contribute panels there, and the tab is offered only while a contribution has
  something to show (`organizations/src/admin/lib/organization-detail-tabs.ts:18`).
  `quote_requests` contributes nothing there today. Nothing in `projects` or `organizations`
  links to `/quote-requests/new`.
- **Tasks on the Quote Request screen already ship.** `tasks/src/admin/index.ts:142` registers
  `quote_request.detail.sidebar` → `zones/QuoteRequestTasksPanel`, behind `tasks:read`; it is
  exercised for the quote zone by `admin/test/modules/tasks/TasksPanel.test.tsx` and its off
  state by `admin/test/modules/tasks/off-state.test.tsx`.

## Clarifications

### Session 2026-12-09

- Q: How large is this, and where is it specified? → A short specification, public in this
  repository, generic: no deployment-specific facts.
- Q: A Project has zero or more Organizations. Which one becomes the buyer? → Exactly one: it is
  prefilled as the buyer. Zero or several: the representative picks the branch on the form
  (zero: whether the action is offered at all is FR-004).
- Q: When is the new Quote Request linked to the Project? → Only when the Quote Request's
  Organization is one of the Project's Organizations and the creating administrator may reach
  the Project (and make the link, see FR-003). Otherwise the Quote Request is still created, just
  not linked, and the representative is told so (FR-008).
- Q: Where does the Organization entry sit? → In the Organization's Sales tab
  (`organization.detail.sales`), not in the screen header.
- Q: How does this relate to the concurrent quote-led CRM work? → That work explicitly leaves
  these entry points out, and its Opportunity follows a Quote Request's Project link through the
  Project link event. So the link made here MUST be the Projects module's own link Command —
  audited, emitting the link event — never a direct write (FR-009).
- Q: Who sees the Project's *New quote request* action? → Only an administrator who may link a
  record to this Project — Project write and `projects:write`, as the manual Quote Request picker
  requires — and who may create a Quote Request (`rfqs:handle`) (FR-003).
- Q: Is the action offered on a Project with no Organization (an internal Project)? → No, it is
  hidden: nothing can be linked to an internal Project (FR-004).
- Q: Where on the Project screen does the action sit? → In the Quote Requests group of the
  Project's linked records, beside the existing link picker (FR-005).
- Q: How does the representative learn whether the link was made? → As on the Opportunity screen
  for a document created from it: "linking…", then "linked as <number>", or "created but not
  linked" with a way to open the Quote Request (FR-008).

Clarify round 2 (2026-12-09): a coverage pass over the whole specification found no further
material ambiguity. Clarify exhausted.

### Analyze 2026-12-09 — coordinator and product-owner defaults (owner may veto)

- Q: Where is a link made from a new Quote Request identifiable as such? → In its audit entry
  only (the link Command records the creating administrator as actor and a source naming the
  Quote Request origin). The Project's history shows the link like a manual one, "linked by
  <administrator>"; it gets no label of its own (FR-009).
- Q: A Quote Request created with a Project origin by no administrator (a server-side create
  under the system scope)? → The origin is refused and nothing is linked; the system is never a
  linking actor (FR-006).
- Q: Does the order in which `projects` and `crm` handle the creation matter? → Not for this
  feature. The concurrent quote-led CRM work confirmed that either order works for it: a link made
  after its Opportunity exists is followed through the link event, and one made before is caught
  by its periodic reconcile.

### Manual walk 2026-12-10 (owner decision)

- Q: The walk found the contact not preset when the form opens from a Project or an Organization
  (the screen presets it only when opened with a customer account). Preset a sole contact, or
  correct the spec? → A: correct the spec. The representative picks the contact; the create
  screen does not change. Buyer and payer prefill, which the owner asked for, behave as
  specified.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — New Quote Request from a Project (Priority: P1)

A sales representative working a Project starts a Quote Request from the Project screen. The
create form opens with the Project's Organization as the buyer when there is only one. Once
saved, the representative is back on the Project, and the Quote Request is among its linked
records.

**Why this priority**: it is the half of the request with new behaviour (the link); the other
two parts reuse what exists.

**Independent Test**: open a Project with one Organization, choose *New quote request*, save a
draft; the Project lists the Quote Request among its linked records.

**Acceptance Scenarios**:

1. **Given** a Project with exactly one Organization that the representative may link records
   to, **When** they choose *New quote request*, **Then** the create form opens with that
   Organization as the branch, the payer preset by the existing rules (the representative picks
   the contact), and a Back link to the Project.
2. **Given** that form, **When** the representative saves a draft without changing the branch,
   **Then** they return to the Project, are told the Quote Request is being linked and then that
   it was linked, and the Project's Quote Requests list it.
3. **Given** a Project with several Organizations, **When** the form opens, **Then** no branch is
   preselected; **When** the representative picks one of the Project's Organizations and saves,
   **Then** the Quote Request is linked to the Project.
4. **Given** the form opened from a Project, **When** the representative picks an Organization
   the Project does not have and saves, **Then** the Quote Request is created, it is not linked,
   and on return they are told it was created but not linked, with a way to open it.
5. **Given** a create request carrying a Project origin the creating administrator may not reach
   or may not link to, or one naming a Project that does not exist, **When** it is saved, **Then**
   the Quote Request is created exactly as without an origin and nothing is linked.

---

### User Story 2 — New Quote Request from an Organization (Priority: P1)

A representative on an Organization's screen starts a Quote Request from its Sales tab; the form
opens with that Organization as the buyer.

**Why this priority**: the most frequent starting point; no form change is needed.

**Independent Test**: open an Organization, Sales tab, *New quote request*; the form shows the
Organization as the branch.

**Acceptance Scenarios**:

1. **Given** an Organization the representative may see and a holder of `rfqs:handle`, **When**
   they open its Sales tab, **Then** a *New quote request* action is there.
2. **When** they choose it, **Then** the create form opens with that Organization as the branch,
   the payer preset by the rules of `specs/199-quote-request-parties/` (only when unambiguous;
   the representative picks the contact), and a Back link to the Organization.
3. **When** they save, **Then** they return to the Organization's Sales tab and are told the
   Quote Request was created, with a way to open it.
4. **Given** `crm` and `projects` both off, **When** the representative opens the Organization,
   **Then** the Sales tab is still offered and holds the action.

---

### User Story 3 — Tasks on the Quote Request screen (Priority: P2)

A representative opening a Quote Request sees the Tasks linked to it.

**Why this priority**: already shipped; this story only holds it with an acceptance test.

**Independent Test**: link a Task to a Quote Request; open the Quote Request; the Task is listed.

**Acceptance Scenarios**:

1. **Given** a Task linked to a Quote Request and a reader with `tasks:read`, **When** they open
   the Quote Request, **Then** the Task is listed with its status, assignees and due date.
2. **Given** `tasks` off, or a reader without `tasks:read`, **When** they open the Quote Request,
   **Then** no Tasks panel is shown and the screen works.

---

### Edge Cases

- **Branch is a child of the Project's Organization.** The Project holds the head office; the
  representative picks a branch below it. The branch is not one of the Project's Organizations,
  so nothing is linked (FR-006); the notice says so.
- **The Organization leaves the Project between opening the form and saving.** The link is
  refused as for a manual link; the Quote Request stays; the notice says not linked.
- **The Quote Request is already in another Project.** Cannot happen for a new Quote Request; if
  the link Command refuses for any reason, the Quote Request stays and nothing else changes.
- **Closed or merged (archived) Project.** The action is shown exactly when the manual Quote
  Request picker is (FR-003 – FR-005), and a link is made exactly when the manual link accepts it
  (FR-006).
- **Rights lost between opening the form and saving.** FR-006 checks the rights at link time; the
  Quote Request is created and the notice says not linked.
- **Create and share, share refused.** The Quote Request exists and the create screen lands on
  it (existing behaviour, FR-002) rather than on the Project. The link is still made under
  FR-006; the Quote Request screen's existing Project panel shows it. No notice of FR-008.
- **The origin names a Project of another tenant, a forged id, or an id of another kind.** No
  link; the Quote Request is created; nothing is disclosed to the caller about the Project.
- **`crm` also subscribes.** For a Project origin `crm` answers `not-ours` and handles the Quote
  Request as it handles one created without origin today. The two outcomes do not depend on the
  order in which the subscribers run.
- **Created by no administrator.** A server-side create under the system scope carrying a Project
  origin: no link (FR-006).
- **Representative goes back without saving.** No Quote Request, no link, no notice.
- **`returnTo` absent or tampered with.** The create screen's existing rule applies (a path
  inside the Admin UI only); a Project origin still links on its own merit.
- **Organization with no active sales channel, blocked, or personal.** The create form behaves
  as it does today when opened with that Organization; this feature adds no rule.

## Requirements *(mandatory)*

### Functional Requirements

**Project entry**

- **FR-001**: The Project screen MUST offer a *New quote request* action that opens the existing
  create screen carrying: the Project as origin; the Project's Organization as the branch when the
  Project has exactly one Organization (none otherwise); and a return address to this Project.
- **FR-002**: The create screen, its fields and its validation MUST NOT change. Everything the
  entry needs travels through the create screen's existing query-string inputs. *Amended at
  acceptance (2026-12-09), deliberately:* the one change allowed is that the screen reads its
  `returnTo` through the admin kit's shared return-address rule, which also refuses control
  characters and whitespace (a security-review hardening). An address the Admin UI builds is
  unaffected. The order create screen still has the old inline rule; aligning it is a follow-up
  outside this feature.
- **FR-003**: The action MUST be shown only to an administrator who may link a record to this
  Project — the same rights the manual Quote Request picker asks for (write on this Project and
  `projects:write`) — and who holds `rfqs:handle`, and only while `quote_requests` is on. Anyone
  else, a reader of the Project included, does not see it.
- **FR-004**: On a Project with no Organization (an internal Project) the action MUST NOT be
  shown.
- **FR-005**: The action MUST sit in the Quote Requests group of the Project's linked records,
  beside the existing link picker; the notice of FR-008 is shown there.

**Linking from the origin**

- **FR-006**: When a Quote Request is created by an administrator with a Project origin, the
  Projects module MUST link it to that Project if and only if all hold: the Project exists; the
  Quote Request's Organization is one of the Project's Organizations; and the creating
  administrator, evaluated as themselves and not as the system, has every right the manual link
  of a Quote Request to that Project requires at that moment (Project visible to them, Project
  write, `rfqs:handle`, Organization in their reach). A create that names no administrator
  links nothing.
- **FR-007**: When any condition of FR-006 fails, or the link Command refuses, the Quote Request
  MUST remain created and unchanged, no link MUST exist, and the reply to the create request MUST
  be the same as for a create request without origin. The refusal is recorded in the operator's
  log only.
- **FR-008**: On return to the Project after saving, the screen MUST tell the representative that
  the Quote Request is being linked, then either that it was linked (naming its number) or that
  it was created but not linked, with a way to open it — the same pattern the Opportunity screen
  uses for a document created from it.
- **FR-009**: The link MUST be made through the Projects module's own link Command: one audited
  Command entry of the existing link action per link, the existing link event emitted, the link
  shown in the Project's linked records and history like any other and attributed there to the
  creating administrator. The audit entry, and only it, also identifies the link as made from
  creating a Quote Request. No direct write.
- **FR-010**: A given create MUST produce at most one link, however often its event is delivered.

**Organization entry**

- **FR-011**: The Organization screen's Sales tab MUST offer a *New quote request* action that
  opens the existing create screen with that Organization as the branch and a return address to
  the Organization's Sales tab. It carries no origin.
- **FR-012**: The action MUST be shown only to a holder of `rfqs:handle`, and only while
  `quote_requests` is on. It MUST NOT depend on `crm` or `projects`; the Sales tab MUST be offered
  when this action is its only contribution.
- **FR-013**: On return after saving, the Sales tab MUST tell the representative that the Quote
  Request was created, naming its number when available, with a way to open it.

**Tasks on the Quote Request**

- **FR-014**: The Quote Request screen MUST keep showing the Tasks linked to it to a reader with
  `tasks:read` while `tasks` is on, and show nothing (without error) otherwise. No new build.
  Held today by `admin/test/modules/tasks/TasksPanel.test.tsx` (quote zone case) and
  `admin/test/modules/tasks/off-state.test.tsx`, with the Quote Request screen's sidebar held by
  `admin/test/modules/quote_requests/RfqDetail.sidebar-zone.test.tsx` (plan: research R-09).

**Module presence (Principle XVII)**

- **FR-015**: `quote_requests` off: neither action is shown anywhere; no Projects subscriber
  work happens because no create event exists.
- **FR-016**: `projects` off: the Project screen does not exist, a Project origin on a create
  request is ignored (no link, no error), and the Organization action is unaffected.
- **FR-017**: `crm` off: both actions and the Project link behave as with `crm` on.
- **FR-018**: `organizations` is the Organization screen's owner; if it is not present the
  Organization action does not exist and nothing else changes. `tasks` off: FR-014's second half.
- **FR-019**: Each module whose surface changes MUST have its off-state test show the new surface
  absent while it is off.

**Permissions, language, discoverability**

- **FR-020**: No new permission code. The actions use existing codes only (`rfqs:handle`, the
  Project rights of FR-003, `tasks:read`).
- **FR-021**: Every new user-facing string (action labels, the notices of FR-008 and FR-013)
  MUST ship in English and Polish.
- **FR-022**: No new command-palette action: both entries act on the record on screen, which a
  palette action cannot name. The `quote_requests` palette entry (open the Quote Requests inbox)
  is unchanged.

### Key Entities

- **Quote Request** — existing; gains nothing. Its Organization decides whether it may be linked.
- **Project link** — existing record of a Quote Request belonging to a Project; created here only
  through the Projects module's link Command.
- **Origin** — existing transient claim `{ type, id }` on the admin create request, not stored by
  the Quote Request. This feature adds one `type`, owned by the Projects module, naming a Project.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: From a Project with one Organization, a representative creates a linked draft Quote
  Request with one action on the Project screen and one save, without choosing the buyer or
  linking by hand.
- **SC-002**: From an Organization, the create form opens with that Organization as buyer in
  100% of attempts by a holder of `rfqs:handle`.
- **SC-003**: 0 links are made for a Project origin that fails any FR-006 condition, across the
  forged, foreign-Organization, unreachable and read-only cases.
- **SC-004**: With any one of `projects`, `quote_requests`, `crm` or `tasks` off, the
  Organization, Project and Quote Request screens open without error and show none of that
  module's surfaces.
- **SC-005**: Every link made from an origin appears exactly once in the audit trail and once in
  the Project's history.

## Out of Scope

- Any change to the Quote Request create form, its fields, presets or party rules.
- A database schema change (none is expected).
- Any change to `crm`, including how it handles a Quote Request created without an Opportunity
  origin.
- A list of an Organization's Quote Requests on its Sales tab.
- Linking an existing Quote Request to a Project (exists today) or unlinking.
- *New order* from a Project or an Organization.
- Storefront changes.

## Assumptions & Dependencies

- The create screen's query-string contract and `createdDocument` hand-back are stable public
  behaviour of `quote_requests` (`quote_requests/docs/quote_requests.md`).
- The Projects module may answer an origin `type` of its own on `rfq.created_by_admin.v1`, as
  `crm` does; `quote_requests` stays ignorant of the word.
- The concurrent quote-led CRM work relies on the Project link event; FR-009 is the contract
  this feature owes it.
- How the representative learns of a missing link (FR-008) follows the Opportunity screen's
  existing pattern; the Organization notice (FR-013) follows the same pattern without the
  linking phase.
- Documentation: `projects` and `quote_requests` module docs are updated with the new entries
  and the Project origin type, in English and Polish where the module documents user behaviour.
