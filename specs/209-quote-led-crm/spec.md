# Feature Specification: Quote-led CRM — one opportunity per quote

**Feature Branch**: `feat/209-quote-led-crm`
**Created**: 2026-12-08
**Status**: Accepted 2026-12-10 by the product owner. The one condition before merge, a test for
FR-023's editing of tags and custom fields on the quote page (tasks.md T081), is met. Every other FR, user story and success criterion is accepted against the code and its
tests (tasks.md *FR → test*). 143 is amended as § *Amendment of 143* says (T080).
History: Draft until then. The owner's decisions of 2026-12-08 are carried in *Clarifications*. Clarify
round 1 (Q1 – Q12) was answered by the owner on 2026-12-08 and is folded into the requirements.
Clarify round 2 (R-4, Q13, Q14) was answered on 2026-12-08 and is folded in. Round 3 found
nothing further: clarify is exhausted. Analyze (2026-12-08, against plan and tasks at
`7818f604ed`) amended the spec for the plan's holes H-1 – H-15 (*Clarifications*, session
analyze) and left two owner questions, AQ-1 and AQ-2. The owner answered them on 2026-12-08, with
security ruling SEC-1 (*Clarifications*, session owner answers after analyze). No question is
open.
**Input**: Some B2B sellers sell only through quotes. Their operators know one sales object, the
quote (the offer), and never think of a separate "opportunity" record. Today the CRM keeps
opportunities as a separate entity, which an operator creates, links and moves on its own screens.
This feature adds a public CRM setting, **off by default**: *opportunity = quote, 1:1*
(**quote-led mode**). When the mode is on, every new quote gets its own opportunity, created and
driven by the system. The opportunity stays as a hidden technical layer: its tabs appear on the
quote's screen, its stages follow what happens to the quote, and no operator creates one by hand.
Deployments that leave the mode off keep opportunities as a separate entity, exactly as today.

## Context

Measured on `origin/master` `6b6ca49826` (2026-12-08). CRM paths are relative to
`packages/modules/crm/` unless they name another package.

- **Existing auto-create from quotes.** The setting `crm.auto_create_from_quote_requests` is off
  by default (`src/manifest.ts:29`, `:66`). It is read platform-wide, with no sales channel
  (`src/backend/services/opportunity-auto-create-service.ts:223-228`). The decision runs in this
  order (`:203-243`): a quote created from within an opportunity is linked to it; a quote already
  linked gets nothing; setting off gets nothing; a quote with no currency gets nothing; otherwise
  an opportunity is created. `crm.auto_create_from_orders` (off by default, per sales channel)
  is the same for orders.
- **What an auto-created opportunity holds today** (`src/backend/services/opportunity-service.ts:151-171`,
  `:395-458`): title "<quote number> — <Organization>", the quote's Organization, currency, no
  sales channel, source `quote_request`, computed value, the start stage, custom fields and one
  link to the quote. The assignee is the default assignment rule for the Organization (`:398`),
  not the quote's creator or assigned operator. These are not copied: the quote's customer
  account (the opportunity has a column for it, `src/backend/entities/crm-opportunity.entity.ts:73`),
  the quote's creator and assigned operator, its sales channel, and its payer (the opportunity has
  no payer).
- **Quote events on the bus.** `rfq.created.v1` (customer submission, and an order's *Clone to
  quote*, which goes through the customer's path with no operator), `rfq.created_by_admin.v1`
  (an operator's quote, also through the cross-module command port), `rfq.approved.v1` (the
  customer accepts, or an operator approves a customer request), `rfq.canceled.v1` (the customer
  rejects **or** an operator cancels, also for a quote never shared), `rfq.modified.v1` and
  `rfq.expired.v1`. Sharing emits no event; it writes only a history entry. An
  `rfq.shared.v1` event was deferred in `specs/192-quote-request-draft-share/` (round 6) "until a
  caller (for example CRM) needs it". This feature is that caller. No event says "an order was
  placed from this quote". An order placed from a quote linked to an opportunity joins that
  opportunity (`src/backend/services/opportunity-link-service.ts:335-339`), and from then on the
  order-status mapping can move it. CRM uses quote events today only to recompute the value
  (`src/backend/index.ts:694-705`, `:1477-1482`).
- **Quote states.** Created from admin, Pending, Canceled, Approved, Completed and Expired
  (`packages/contracts/src/quote-requests.ts:38-45`). Since spec 192 an operator's quote also
  starts as **Not shared** (the "draft") and is shared in one action. Validity counts from
  sharing, and a draft never expires. A customer-submitted request is never "shared": spec 199
  speaks of its **first response** instead.
- **Quote parties** (`specs/199-quote-request-parties/`): a quote holds a buyer (branch), a payer
  (may be empty, "to be picked") and a contact. These can change after creation: contact
  (FR-009a), branch on a draft (FR-009), payer re-pick or one-time fill (FR-009, FR-011, FR-013),
  and Organization merge (FR-015). 199's *Out of Scope* leaves CRM links, a source file and a
  quote stage to a later feature. They land here.
- **Projects.** A project links orders, quotes and opportunities by value
  (`packages/modules/projects/src/backend/services/link-service.ts`). The projects module can be
  switched off.
- **Stages and mappings.** There is one platform-wide workflow. Stages are edited under
  `crm:configure`, each stage's kind is `open`, `won` or `lost`
  (`src/backend/entities/crm-opportunity-status.entity.ts:6`), and exactly one stage is the start.
  The lost reason is free text. There is no "system-only" stage flag. The order-status → stage
  mapping (`crm_order_status_mappings`, admin `src/admin/pages/workflow/OrderStatusMappings.tsx`)
  is applied with actor `system` and cause `order_status`. The cause is one of `manual`,
  `order_status` and `system` (`packages/contracts/src/crm.ts:1475`). A closed opportunity is not
  reopened by the mapping (143 User Story 2, scenario 5). An `OpportunityTransitionGuard`
  (`packages/contracts/src/crm.ts:1609-1637`) can refuse a transition by actor or cause. The
  status events carry `fromKind` and `toKind`.
- **Quote screen.** `packages/modules/quote_requests/src/admin/pages/RfqDetail.tsx` offers the
  zones `quote_request.detail.sidebar`, `quote_request.detail.tabs` (record tabs; the ids
  `overview`, `modify` and `history` are reserved, so a CRM history tab needs another id) and
  `.after` (`packages/contracts/src/admin-contributions.ts:1076-1080`, props `{ quoteRequestId }`).
  CRM already puts a panel in the sidebar (`src/admin/index.ts:173`,
  `src/admin/zones/QuoteRequestOpportunity.tsx`), which shows the linked opportunity or offers
  *Link to an opportunity* and *Create opportunity* (143 User Story 17). The opportunity's own
  tabs (`src/admin/pages/opportunity-detail/tabs/`) are Overview, Events, Notes, Messages,
  Attachments, History and Links. The tasks module adds a tab to `opportunity.detail.tabs`
  (`packages/modules/tasks/src/admin/index.ts:146`).
- **Operator entry points to opportunities** (`src/admin/index.ts:120-200`, `src/manifest.ts:440-530`):
  the menu's *Opportunities* (list and board on one route), *Calendar*, *Analytics* and
  *Configuration*. In the command palette: open opportunities, *New opportunity*, open the board,
  analytics, calendar, tags and workflow. Panels on the Organization card, the order sidebar and
  the quote sidebar. Mentions and deep links `/opportunities/:id`.
- **Permissions.** No separate create permission exists: the `/new` route and creating an
  opportunity both need `crm:write`, which also guards notes, messages, events and attachments.
  The menu and the quote-page zones need `crm:read`. Auto-create runs as the system, whatever the
  operator's role.

## Vocabulary

| Term | Meaning |
| --- | --- |
| **Quote-led mode** | The new CRM setting *opportunity = quote, 1:1*. Off by default. |
| **Quote's opportunity** | The opportunity the system created for one quote in quote-led mode. Exactly one per quote, and that quote is its only quote. |
| **Quote trigger** | A named thing that happens to a quote and can move its opportunity: shared, accepted, converted to an order, rejected, cancelled, expired. The list can grow (FR-047). |
| **Trigger mapping** | A configured rule: when quote trigger T happens, move the quote's opportunity to stage S. Admin-editable, like the order-status mapping. |
| **Closing stage** | A stage whose kind is won, lost or the new *closed (not lost)*. |
| **Closed (not lost)** | A new stage kind: the opportunity is closed, neither won nor lost, and is left out of lost reports. Meant first for a later "superseded by a new quote derived from this one" trigger. |

## Scope

Mode-gated (happens only while quote-led mode is on):

1. Every new quote gets its own opportunity, created by the system on every creation path
   (FR-010 – FR-014).
2. The opportunity inherits the quote's data (FR-015 – FR-019).
3. One screen: the opportunity's tabs on the quote's admin page (FR-020 – FR-026).
4. No manual opportunity: entry points are removed and the server refuses operator-made
   opportunities and manual links (FR-030 – FR-036).
5. Stages move on quote triggers through the trigger mapping. Operators move cards only between
   open stages (FR-040 – FR-049).

Unconditional additions (present whatever the mode, so that the off state can be stated
exactly, FR-003):

6. The domain event `rfq.shared.v1`, emitted by the quote-requests module when a quote is shared
   (FR-050 – FR-052). With no consumer it changes nothing an operator or customer sees.
7. The stage kind *closed (not lost)* in the CRM's model and published contracts (FR-053 – FR-056).
   It is offered to operators only while the mode is on (Q12).
8. A payer on the opportunity record (FR-016). It is empty on every opportunity not created in
   quote-led mode.
9. In-process quote events that CRM needs as signals (FR-003, amended at analyze A-1). Nothing
   consumes them while the mode is off, and none is offered to outbound webhooks.
10. The `.v2` webhook events `crm.opportunity.status_changed.v2` and `crm.opportunity.closed.v2`,
    emitted beside v1 whatever the mode (FR-055, AQ-1 = A).

## Clarifications

### Owner decisions (2026-12-08)

Carried as decisions. They are not open.

- D-1: Quote-led mode is a public CRM setting, off by default. While it is off, the CRM behaves
  exactly as today (FR-001 – FR-003).
- D-2: While it is on, every new quote gets one opportunity automatically, on every creation path:
  customer submission, operator in the Admin UI, and an order's *Clone to quote* (the cross-module
  command port is derived, R-1). The opportunity inherits the buyer Organization, the contact, the owner (the
  quote's assigned operator or creator; the default assignment rule when the quote has none), the
  payer, the project link, the currency, the sales channel, the value (computed from the
  documents, never counted twice) and the custom fields.
- D-3: No backfill. Quotes that exist when the mode is switched on get no opportunity afterwards.
- D-4: One screen. The opportunity's events, notes, messages, history and attachments appear on
  the quote's admin page. The operator never has to open the opportunity record. Attachments there
  are private: never shown to the customer, never in the PDF. An operator may attach a "source
  file" (for example the customer's original inquiry) as one of them.
- D-5: No manual opportunity. There is no *New opportunity* action and no separate opportunities
  menu entry or list for operators. The only entry point is *New quote*. The board and analytics
  keep working, but show quotes. This must not break auto-creation, which runs as the system.
- D-6: Stages are driven by quote triggers through a configurable mapping that admins can edit,
  keyed on triggers, not on status codes. Examples: shared → "Shared"; customer accepts or quote
  converted to an order → won; customer rejects or operator cancels → lost, with the reason as
  free text (a reason dictionary is a later feature; this one leaves a hook for it); quote
  expired → "Expired". Validity counts from sharing, and drafts never expire.
- D-7: `rfq.shared.v1` is added. This feature is the "first consumer" spec 192 waited for.
- D-8: A new stage kind, *closed (not lost)*, is added: neither won nor lost, and left out of lost
  reports. The trigger that will use it ("superseded by a new quote derived from this one") comes
  with a later "new quote based on this one" feature. This feature only makes room for it.
- D-9: Operators may move a card on the board only between open stages. Closing stages are set by
  the system.
- D-10: Out of scope: renaming "Opportunity" to "Quote" in UI strings; a quote change-request
  status and a reasons dictionary; creating quotes from a project or a customer card; migration
  from external systems. Orders without a quote never create opportunities.

### Session 2026-12-08 (clarify round 1, owner answers)

Every answer is the recommended option.

- Q1 → **A**: quote-led mode implies automatic creation. While the mode is on,
  `crm.auto_create_from_quote_requests` is ignored and shown as included in the mode. The new
  inheritance (owner, contact, payer, sales channel, project) applies only in the mode (FR-002).
- Q2 → **A**: the quote triggers and the order-status mapping may both move the opportunity while
  it is open. The first closing stage reached by either is final (FR-046).
- Q3 → **A**: the board stays as the *Quotes board* entry point, and its cards open the quote. The
  *Opportunities* list is withdrawn. Analytics and the calendar stay. Every link to an opportunity
  leads to its quote: deep link, Organization and order panels, mentions, palette (FR-023, FR-032).
- Q4 → **A**: the opportunity follows every later change of the quote's parties and project links
  (FR-019).
- Q5 → **A**: the owner follows the quote's assigned operator, and it cannot be changed separately
  (FR-017, FR-019).
- Q6 → **B**: the first switch-on seeds only what is missing: stages Shared (open), Won (won),
  Lost (lost), Expired (lost), Superseded (closed, not lost), Discarded (closed, not lost), plus the
  default trigger mapping. It touches nothing that exists and seeds only once (FR-049). The
  *Discarded* stage follows from Q10 = B.
- Q7 → **A**: switching the mode off keeps the pairs. Their opportunities become ordinary
  opportunities, nothing is deleted, and switching on again affects only new quotes (FR-005).
- Q8 → **A**: anyone who can open the quote and holds `crm:read` sees its CRM tabs (FR-026).
- Q9 → **A**: the first response to a customer-submitted request or *Clone to quote* counts as the
  *shared* trigger (FR-041).
- Q10 → **B**: cancelling a never-shared draft is a separate trigger, *draft discarded*. Its
  default mapping is a *closed (not lost)* stage (FR-041).
- Q11 → **A**: every tab contributed to the opportunity's screen (the tasks tab included) also
  appears on the quote. Tags and opportunity custom fields are edited in the quote's CRM sidebar
  panel. The value is always computed, and the title is automatic (FR-018, FR-025).
- Q12 → **A**: the *closed (not lost)* kind is offered in the stage editor only while the mode is
  on (FR-056).
- Derived rules R-1, R-2, R-3, R-5, R-6 and R-7 stand: the owner raised no objection. R-4 stays open
  (answered in round 2).

### Session 2026-12-08 (clarify round 2)

A coverage pass over the spec as amended by round 1. Two new questions affect the plan and the
tests: Q13 and Q14 (*Open Questions*). Everything else is Clear, or left to the plan: the retry
of a failed auto-create, how seeding recognises an existing stage, and how the CRM learns of the
first response.

### Session 2026-12-08 (clarify round 2, owner answers)

- R-4 → **A**: quote-led mode does not touch `crm.auto_create_from_orders`. That setting keeps
  working as configured (off by default). A deployment that wants quote-only CRM leaves it off
  (FR-033).
- Q13 → **A**: classic opportunities (not created in quote-led mode) stay workable as today. They
  are shown on the board, open their own screen, and may be moved, closed and edited by hand. The
  quote-led limits apply only to quotes' opportunities. No new classic opportunity can be created
  and no new link can be made while the mode is on (FR-030, FR-031) (FR-032, FR-045, FR-048).
- Q14 → **A**: in quote-led mode a project's linked records list the quote only. A quote's
  opportunity is not listed separately (FR-015, FR-019).
- The *Discarded* stage in the Q6 seed set: the owner raised no objection, and it stays (FR-049).
- Owner, 2026-12-08: renaming "Opportunity" in UI strings is a separate public feature (instance
  translation overrides), not numbered yet. It stays out of scope here (D-10).

### Session 2026-12-08 (clarify round 3)

A coverage pass over the spec as amended by round 2. No question that changes the plan or the
tests remains. Every taxonomy category is Clear, or left to the plan: the retry of a failed
auto-create, how seeding recognises an existing stage, how the CRM learns of the first response,
and how the projects module tells a quote's opportunity from a classic one. **Clarify exhausted.**

### Session 2026-12-08 (analyze)

`speckit.analyze` over `spec.md`, `plan.md`, `research.md`, `data-model.md`, `contracts/` and
`tasks.md` at `7818f604ed`. The planner's spec holes (research R-14) are ruled here. A-n are
product-owner rulings derived from the owner's decisions and house rules, not owner answers. FRs
cited by tasks keep their numbers; each amended FR says "amended at analyze".

- A-1 (H-1, H-2): FR-003 listed `rfq.shared.v1` as the only new event, and the plan read that as a
  ban on signals it needs. The intent of D-1 is that the off state behaves as today. An in-process
  event that nothing consumes while the mode is off, and that is not offered to webhooks, does not
  change that. FR-003 is amended to allow such quote events.
  - Resubmit ("Submit again", 199 hole 4: a new quote) is a creation path under D-2 and FR-010. It
    MUST get its opportunity.
  - Following parties and reassignment (FR-019, FR-017) MUST be done within one minute.
  - Whether these use new events or the plan's reconcile is the plan's choice.
- A-2 (H-3): the edge case "refused …, as for the order-status mapping today" had a wrong premise:
  today, deleting a mapped stage removes its order-status mapping rows. Ruled: deleting a stage
  used by the **trigger** mapping is refused. The order-status mapping keeps today's behaviour
  (FR-003). The edge case is corrected.
- A-3 (H-4): FR-049 also seeds the missing transitions without which a seeded mapping could never
  apply. Q6 = B meant the defaults work once switched on. Seeding adds transitions only; it never
  removes or changes one.
- A-4 (H-5): when an operator lacks the permission to open quotes, a place that would lead to the
  quote's page shows the quote's number as plain text, without a link, and opens nothing else
  (FR-032). This grants no new access (FR-022, FR-026) and avoids a dead end.
- A-5 (H-6): in quote-led mode, deleting a quote's opportunity is refused for everyone, including
  `crm:configure` (FR-031). It would break 1:1 (FR-012, D-5). A classic opportunity is deleted as
  today (Q13).
- A-6 (H-7): the CRM tabs follow the platform's record-tab placement rule
  (`specs/197-universal-record-tabs/` RT11: after the host's content tabs, before its *History*).
  The words "after the quote's own" in FR-020 are replaced.
- A-7 (H-9): FR-054 named reports CRM analytics does not have. Ruled: every existing analytics
  figure that splits by outcome counts *closed (not lost)* as neither won nor lost. No new report is
  added.
- A-8 (H-10): a pre-mode classic opportunity linked 1:1 to a quote shows its tabs on the quote page
  (*Edge Cases*). It stays classic in every other respect (Q13, FR-048). The plan agrees.
- A-9 (H-11, H-12): with AQ-1 = A, the new webhook event versions are an unconditional addition
  (*Scope* 10). They are emitted whatever the mode. With the mode off they never carry the new kind
  or cause, because no stage of that kind is offered (FR-056).
- A-10 (H-13): a pair that gained another document, a manual value or a manual close while the mode
  was off keeps it when the mode is switched on again; nothing is undone (FR-005). From then on the
  quote-led limits apply to it. FR-012 governs links made while the mode is on.
- A-11 (H-14): FR-026 is about what the quote page shows. The CRM's own routes keep today's checks
  (CRM permissions and the Organization's reach). Since a quote's opportunity always has the quote's
  Organization (FR-015, FR-019), both reach the same operators. FR-026 is clarified.
- A-12 (H-15): "create an order or a quote from within an opportunity" sent directly in the mode is
  another module's create, which CRM cannot refuse. Ruled: the document is created, the claim to
  link it to the opportunity is ignored and logged, and a quote so created gets its own opportunity
  (FR-010). User Story 4, scenario 6 is amended.
- Open for the owner: H-8 (an unanswered customer request cancelled by an operator) is AQ-2. The
  versioning choice of plan research R-01 is AQ-1.
- Note for the coordinator, not this feature: resubmit has never announced `rfq.created.v1`
  (`quote-request-buyer-commands.ts`, "It announces no domain event — it never has"), so webhooks
  and the existing `crm.auto_create_from_quote_requests` miss resubmitted requests today. A-1 does
  not change that announcement (FR-003). Whether it is a defect is a separate decision.

### Session 2026-12-08 (owner answers after analyze)

- AQ-1 → **A**: the new kind and the new cause reach webhook subscribers through new versions,
  `crm.opportunity.status_changed.v2` and `crm.opportunity.closed.v2`. They are emitted beside v1
  whatever the mode. v1 keeps its vocabulary, so a closed (not lost) deal reads as *lost* to a v1
  subscriber. There is no in-place break (FR-055).
- AQ-2 → **A**: an operator cancelling a customer request that has had no first response is the
  *cancelled* trigger, so lost (FR-041).
- SEC-1 → **A** (security review, owner): for a trigger move caused by the customer, the v2
  status event carries no customer free text. Its reason is empty, and a code says what kind of
  reason it was. The customer's text stays inside the CRM (FR-044).
- Derived from SEC-1 (product owner): the same transition is also announced on v1, so v1 MUST NOT
  carry the customer's text either. Its reason is empty for such a move. Otherwise SEC-1 would
  protect nothing (FR-044).
- Not adopted, coordinator's acceptance of the architect's position: refusing a contact or payer
  from another Organization during follow-the-quote. Spec 199 allows a head-office contact and a
  linked payer from other Organizations, so FR-019 follows them as they are.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Every new quote gets its own opportunity, filled from the quote (Priority: P1) — MVP

A seller runs in quote-led mode. Whether a customer submits a request, an operator builds a quote,
another module creates one through the command port, or an operator clones an order to a quote,
the quote gets its own opportunity. That opportunity names the same buyer, contact, payer,
project, currency, sales channel and owner. Nobody keys anything in twice.

**Why this priority**: Without the automatic, correctly filled opportunity, the CRM layer is
empty or wrong, and every other story depends on it.

**Independent Test**: Switch the mode on. Create a quote on each creation path. For each, read the
linked opportunity's Organization, contact, payer, project, currency, sales channel, owner, value
and custom fields, and compare them with the quote.

**Acceptance Scenarios**:

1. **Given** quote-led mode is on, **When** an operator creates a quote (saved without sharing or
   created and shared), **Then** exactly one opportunity is created and linked to it. Its
   Organization is the quote's buyer, its contact the quote's contact, its payer the quote's payer,
   its currency the quote's document currency, its sales channel the quote's channel, and its owner
   the quote's assigned operator, or the creating operator when none is assigned.
2. **Given** quote-led mode is on, **When** a customer submits a quote request from the storefront,
   **Then** one opportunity is created as in scenario 1, and its owner is chosen by the default
   assignment rule, because no operator is on the quote. After *Submit again* the new quote may keep
   the earlier quote's assigned operator (219 FR-024); the owner is then that operator.
3. **Given** quote-led mode is on, **When** an operator uses *Clone to quote* on an order,
   **Then** the new quote gets its own new opportunity, with the owner from the default assignment
   rule. This holds even when the source order already belongs to another opportunity, and that
   opportunity is not changed.
4. **Given** quote-led mode is on, **When** another module creates a quote through the
   cross-module command port, **Then** one opportunity is created as in scenario 1.
5. **Given** a quote linked to a project, **When** its opportunity is created, **Then** the
   opportunity is linked to the same project. **When** the quote is later linked to another
   project or unlinked from one, **Then** the opportunity's project links follow (Q4).
6. **Given** a quote whose payer is empty ("to be picked", spec 199), **When** its opportunity is
   created, **Then** the opportunity's payer is empty too.
7. **Given** a quote with custom-field values, **When** its opportunity is created, **Then** every
   value whose field exists on opportunities under the same code is carried.
8. **Given** the opportunity's value is computed, **When** an order is placed from the quote and
   joins the opportunity, **Then** the value counts that business once, not twice (as 143 User
   Story 8, scenario 4).
9. **Given** quotes that existed before the mode was switched on, **When** the mode is switched
   on, **Then** none of them gets an opportunity, then or later (D-3).
10. **Given** a quote created while the mode is on, **When** anything later happens to it,
    **Then** it never gets a second opportunity.
11. **Given** quote-led mode is on, **When** the quote's contact, buyer (on a draft) or payer
    changes (also a one-time fill of an empty payer, or an Organization merge), **Then** the
    opportunity's contact, Organization or payer follows, and its history records the change (Q4).
12. **Given** quote-led mode is on, **When** the quote is assigned to another operator, **Then**
    the opportunity's owner follows. **When** an operator tries to change the opportunity's owner
    on its own (board, sidebar, API), **Then** it is refused with a message that the owner follows
    the quote (Q5).

---

### User Story 2 — The operator works the sale on the quote's screen alone (Priority: P1)

An operator opens a quote and finds, as tabs next to its overview, modify and history tabs, the
CRM's events (with reminders), notes, internal messages, CRM history and private attachments. They
attach the customer's original inquiry as a "source file". They never open an opportunity record.

**Why this priority**: The mode exists so that sellers work with one object. Without the tabs on
the quote, they would still have to open a second record.

**Independent Test**: In quote-led mode, open a quote as an operator with `crm:read` and
`crm:write`. Add an event, a note, a message and an attachment from the quote's tabs. Confirm they
are stored on the quote's opportunity, that the customer's view and the quote PDF show none of
them, and that an operator without `crm:read` sees the quote page as without CRM.

**Acceptance Scenarios**:

1. **Given** quote-led mode is on and a quote with its opportunity, **When** an operator who can
   open the quote and holds `crm:read` opens it, **Then** the tabs Events, Notes, Messages,
   Attachments and CRM history are shown on the quote page, after the quote's own tabs, with the
   opportunity's content. So is every other tab contributed to the opportunity's screen, such as
   the tasks module's (Q11). The CRM's own reach rule for opportunities does not hide them (Q8).
2. **Given** the operator also holds `crm:write`, **When** they add an event, a note, a message
   or an attachment from those tabs, **Then** it is saved on the quote's opportunity and appears
   in the CRM history. **Given** they hold `crm:read` only, **Then** the tabs are read-only, as
   on the opportunity's own screen.
3. **Given** an attachment (for example the source file) added on the quote page, **When** the
   customer opens the quote on the storefront, or the quote's PDF is previewed, downloaded or sent,
   **Then** the attachment, its name and every other CRM tab's content are absent.
4. **Given** an operator without `crm:read`, **When** they open the quote, **Then** no CRM tab,
   panel, heading or empty space appears, and the page is identical to the one without the CRM.
5. **Given** quote-led mode is on and a quote with no opportunity (created before the mode, or
   skipped, see *Edge Cases*), **When** an operator opens it, **Then** no CRM tab appears, the CRM
   sidebar panel says the quote has no sales record, and no action to create or link one is
   offered.
6. **Given** quote-led mode is off, **When** an operator opens any quote, **Then** the page is as
   today: the sidebar panel with its link and create actions, and no CRM tabs.
7. **Given** quote-led mode is on, **When** the quote page shows the CRM sidebar panel, **Then** it
   shows the opportunity's stage, owner, value, tags and custom fields, with no link to the
   opportunity record (Q3).
8. **Given** an operator with `crm:write`, **When** they change the tags or an opportunity custom
   field in the quote's CRM sidebar panel, **Then** the change is saved on the opportunity. The
   panel offers no title, owner or value-mode editing: the title is automatic, the owner follows
   the quote and the value is always computed (Q5, Q11).

---

### User Story 3 — The quote's progress moves its stage (Priority: P1)

A CRM administrator maps quote triggers to stages: shared → "Shared", accepted → "Won", converted
to an order → "Won", rejected by the customer → "Lost", cancelled by the operator → "Lost",
expired → "Expired". From then on each quote's opportunity moves by itself, and the board and
analytics show where every quote stands.

**Why this priority**: The board and analytics are only true if stages follow the quote. Nobody
moves a card by hand for something the quote already knows.

**Independent Test**: Configure the trigger mapping. Share a quote, let a second expire, have the
customer accept a third and reject a fourth, and cancel a fifth. Confirm each opportunity's stage
and its history, which names the quote trigger as the cause.

**Acceptance Scenarios**:

1. **Given** a mapping "shared → Shared", **When** an operator shares a quote (also *Create and
   share*), **Then** the quote's opportunity moves to Shared, and its history names the share as
   the cause.
2. **Given** a mapping "accepted → Won (won kind)", **When** the customer accepts the shared quote,
   or an operator approves a customer request (199 hole 3), **Then** the opportunity is won.
3. **Given** a mapping "converted to an order → Won", **When** an order is placed from the quote,
   **Then** the opportunity is won, if it is not already closed.
4. **Given** a mapping "rejected by the customer → Lost", **When** the customer rejects the quote
   with a reason, **Then** the opportunity is lost and its lost reason is that reason's text.
   **Given** no reason was given, **Then** the lost reason names the trigger.
5. **Given** a mapping "cancelled by the operator → Lost", **When** an operator cancels a shared
   quote with a reason, **Then** the opportunity is lost with that reason.
   - (5a) **Given** a mapping "draft discarded → Discarded (closed, not lost)", **When** an
     operator cancels a draft that was never shared, **Then** the opportunity moves to Discarded
     and is counted neither as won nor as lost (Q10).
6. **Given** a mapping "expired → Expired", **When** a shared quote passes its validity date and
   the expiry sweep expires it, **Then** the opportunity moves to Expired. A draft never expires,
   so never moves this way.
7. **Given** a trigger with no mapping, **When** it happens, **Then** the opportunity does not
   move.
8. **Given** the workflow does not permit the transition a mapping asks for, **When** the trigger
   happens, **Then** the opportunity stays where it is and the skipped change is recorded on it
   with the reason (as 143 User Story 2, scenario 3).
9. **Given** an opportunity already in a closing stage, **When** a later trigger happens,
   **Then** it is not reopened (as 143 User Story 2, scenario 5).
10. **Given** an order placed from the quote has joined the open opportunity and the order-status
    mapping is configured, **When** the order's status changes, **Then** the order-status mapping
    moves the opportunity as today. **Given** the opportunity is already closed (for example won
    on acceptance), **When** the order is later cancelled, **Then** the opportunity stays won: the
    first closing stage reached by either mapping is final (Q2).
11. **Given** quote-led mode is on, **When** an operator drags a card on the board between two
    open stages, **Then** the move is made. **When** they drag it into or out of a closing stage,
    or choose "close as won/lost" anywhere, **Then** the move is refused with a message that the
    quote's progress sets that stage.
12. **Given** a customer-submitted request (or *Clone to quote*), which is never "shared",
    **When** the operator sends the first response, **Then** the *shared* trigger fires and the
    opportunity moves as mapped for it. Later responses do not fire it again (Q9).
13. **Given** the board in quote-led mode, **When** it is opened from the menu (*Quotes board*),
    **Then** each card names its quote (number, buyer, value). Opening a card leads to the quote's
    page (Q3).

---

### User Story 4 — Nobody creates or links an opportunity by hand (Priority: P2)

In quote-led mode the operator's only way to start a sale is *New quote*. Nothing in the Admin UI
offers *New opportunity*, *Link to an opportunity* or a separate opportunities list, and the
server refuses the same actions sent directly.

**Why this priority**: 1:1 holds only if nothing else can make or link an opportunity. Hiding
buttons alone would leave the API open to break it.

**Independent Test**: In quote-led mode, look for every entry point listed in *Context* and
confirm each is gone or refused. Send the create and link requests directly as an operator with
`crm:write` and confirm they are refused. Confirm a customer submission still creates its
opportunity.

**Acceptance Scenarios**:

1. **Given** quote-led mode is on, **When** an operator with `crm:write` looks at the menu, the
   command palette, the Organization card, the order sidebar and the quote sidebar, **Then** none
   offers *New opportunity*, *Create opportunity* or *Link to an opportunity*. The *Opportunities*
   list is not in the menu or the palette. The board is in the menu as *Quotes board* (Q3).
   - (1a) **Given** quote-led mode is on, **When** an operator opens a deep link
     `/opportunities/:id` of a quote's opportunity, a mention of it, or its row in the Organization
     or order panel, **Then** they land on the quote's page (Q3).
2. **Given** quote-led mode is on, **When** an operator sends a create-opportunity request
   directly, or opens the `/new` route, **Then** it is refused, and nothing is created.
3. **Given** quote-led mode is on, **When** an operator links or unlinks an order or a quote to or
   from an opportunity, directly or through the API, **Then** it is refused. The only automatic
   link left is an order placed from the quote, which joins the quote's opportunity.
4. **Given** quote-led mode is on, **When** a customer submits a request or *Clone to quote* runs,
   **Then** the quote's opportunity is still created (system actor).
5. **Given** quote-led mode is on and `crm.auto_create_from_orders` is on, **When** an order is
   placed that was not made from a quote, **Then** an opportunity is created for it as today: the
   mode does not touch that setting (R-4). It is a classic opportunity (Q13).
7. **Given** quote-led mode is on and an open classic opportunity, **When** an operator opens it
   from the board, a deep link or the Organization card, **Then** its own screen opens. They may
   move it between any stages the workflow permits, close it as won or lost, and edit it as today.
   They cannot link new documents to it (FR-031) (Q13).
6. **Given** quote-led mode is on, **When** an operator uses "create an order (or a quote) from
   within an opportunity" (143 User Story 10), **Then** it is not offered. If sent directly, the
   document is created by its own module, the claim to link it to the opportunity is ignored and
   logged, and a quote so created gets its own opportunity (amended at analyze, A-12).
8. **Given** quote-led mode is on, **When** an operator with `crm:configure` deletes a quote's
   opportunity, directly or through the API, **Then** it is refused and nothing is written. A
   classic opportunity is deleted as today (A-5).
9. **Given** quote-led mode is on and an operator with `crm:read` who may not open quotes, **When**
   they meet a quote's opportunity on the board, in analytics, in the calendar or in a mention,
   **Then** they see the quote's number as plain text without a link (A-4).

---

### User Story 5 — Off is today, and switching is safe (Priority: P2)

A deployment that never switches the mode on sees no change. A deployment that switches it on
gets the behaviour above for new quotes only. A deployment that switches it off later keeps every
opportunity and its history.

**Why this priority**: Most deployments keep opportunities as a separate entity, so the off state
must be exactly today. Switching must not lose sales history.

**Independent Test**: Run the CRM's and quote requests' existing acceptance tests with the mode
off and confirm they are unchanged. Switch the mode on, create quotes, switch it off, and confirm
the pairs and their content are intact.

**Acceptance Scenarios**:

1. **Given** quote-led mode is off (the default), **When** any quote, order or opportunity is
   created, worked or closed, **Then** behaviour, screens, menus, actions and stored data are as
   before this feature, apart from the unconditional additions of *Scope* 6 – 8.
2. **Given** quote-led mode is on and the CRM module is switched off, **When** quotes are created,
   **Then** no opportunity is created, the quote page has no CRM content, and nothing is created
   retroactively when the CRM is switched back on.
3. **Given** quote-led mode is switched off after quotes were paired, **When** an operator works
   with them, **Then** each pair stays linked, and its opportunity is an ordinary opportunity: in
   the *Opportunities* list, with manual stage moves, closing, owner change and linking back.
   Trigger mappings no longer move it, and the quote page shows today's sidebar panel and no CRM
   tabs. Nothing is deleted (Q7).
5. **Given** quote-led mode is switched on for the first time, **When** the workflow lacks the
   stages and trigger mapping of Q6, **Then** the missing ones are seeded once and nothing that
   exists is changed. **When** the mode is switched off and on again, **Then** nothing is seeded
   again, even if an administrator deleted a seeded stage (Q6).
4. **Given** quote-led mode is switched back on, **When** new quotes are created, **Then** they get
   opportunities. Quotes created while it was off get none (D-3).

---

### User Story 6 — Room for "closed, not lost" (Priority: P3)

A later feature will let an operator make a new quote based on an existing one. The old quote's
opportunity should then close as *superseded*: neither won nor lost. This feature adds the stage
kind and lets a later feature add the trigger without reworking the mapping.

**Why this priority**: Nothing in this feature fires the trigger. Without the kind, though, the
later feature would have to change the stage model and every report.

**Independent Test**: Create a stage of kind *closed (not lost)*, move a test opportunity into it
through a test trigger, and confirm it leaves the pipeline, is not counted as lost or won in
analytics, and reports `closed` in the status events.

**Acceptance Scenarios**:

1. **Given** a CRM administrator, **When** they create a stage, **Then** they may give it the kind
   *closed (not lost)* while quote-led mode is on. **Given** the mode is off, **Then** the kind is
   not offered (Q12). A stage that already has the kind keeps it and still works.
2. **Given** an opportunity in such a stage, **When** analytics compute win rate, lost value and
   lost reasons, **Then** it is in none of them. It is counted as closed, not as open pipeline.
3. **Given** another feature registers a new quote trigger, **When** a CRM administrator opens the
   trigger mapping, **Then** the new trigger is listed and can be mapped like the built-in ones.

### Edge Cases

- **Quote with no currency.** Since spec 199 every new quote has a document currency. If none can
  be determined, no opportunity is created, the skip is logged with its reason, and the quote
  page shows the "no sales record" state (User Story 2, scenario 5). No operator create is offered.
- **Auto-create fails** (for example a transient error). The quote is saved regardless: the CRM
  never blocks a quote. The failure is logged in full, and the quote shows the "no sales record"
  state until a system retry succeeds. Whether there is a retry, and how, is left to the plan.
- **Customer submission or *Clone to quote*, no operator on the quote.** The owner comes from the
  default assignment rule. When the quote is later assigned, the owner follows (Q5).
- **Clone to quote from an order that already belongs to an opportunity.** The new quote gets its
  own new opportunity, and the order stays where it was (User Story 1, scenario 3).
- **Quote parties changed after creation**: contact (199 FR-009a), buyer on a draft (FR-009),
  payer re-pick or one-time fill of an empty payer (FR-009, FR-011, FR-013), Organization merge
  (FR-015), project link added or removed later. The opportunity follows each change (Q4).
- **Quote already linked to an opportunity made before the mode was on** (an operator linked it,
  or the old auto-create made it). When the mode is switched on, that pair is left as it is, and
  no second opportunity is made. The quote's screen shows its tabs only if the pair is 1:1 (the
  opportunity has this one quote). Otherwise the quote shows the "no sales record" state and the
  opportunity stays a classic one. Trigger mappings move only opportunities created in quote-led
  mode.
- **Mode switched off later with existing pairs.** The pairs stay, and their opportunities become
  ordinary ones (Q7, User Story 5, scenario 3).
- **Classic opportunities that are open when the mode is switched on** (made by hand or by the old
  auto-create before the switch). They stay workable as today: on the board, on their own screen,
  moved and closed by hand. The quote-led limits apply only to quotes' opportunities (Q13).
- **Operator without `crm:read` opens the quote.** The quote page is as without the CRM (User
  Story 2, scenario 4). The CRM still creates and moves the opportunity in the background.
- **Operator sees the quote but not its opportunity.** Quote visibility follows the buyer (199
  PQ-3), while CRM visibility can follow the opportunity's owner (143: a Sales Rep sees Events
  only of their own opportunities). In quote-led mode the tabs on the quote page follow the quote's
  visibility plus `crm:read` (Q8).
- **Won through an order placed from the quote.** The order joins the opportunity (existing). With
  "converted to an order → Won" mapped, the opportunity is won. A later order status, for example
  cancelled, does not move it again (Q2).
- **Accepted and then converted.** Accepted moves the opportunity to won first. Conversion then
  moves nothing, because a closed opportunity is not reopened or moved again by a trigger
  (User Story 3, scenario 9).
- **Expired quote revised by the operator.** If the platform lets a revision bring an expired
  quote back, the opportunity stays in its closing stage (no reopen). The operator makes a new
  quote, which gets a new opportunity.
- **Quote requests module switched off.** No quote is created, so nothing happens. The trigger
  mapping screen says it needs the Quote Requests module.
- **Projects module switched off.** The project link is not inherited. Nothing else changes.
- **A project's linked records.** A quote and its opportunity are both linked to the project
  (FR-015, Q4). In quote-led mode the project lists the quote only (Q14).
- **A stage used by the trigger mapping is deleted.** It is refused while a trigger mapping row
  uses it. The order-status mapping keeps today's behaviour, where deleting a stage removes its
  rows (corrected at analyze, A-2).
- **Customer resubmits a request ("Submit again").** The new quote gets its own opportunity, as a
  customer submission (FR-010, A-1).
- **A pair changed while the mode was off.** Another document, a manual value or a manual close
  added while off stays when the mode is switched on again. The limits apply from then on (A-10).
- **Analytics and currencies.** Totals never add amounts in different currencies (as 199 FR-022
  for the quote list).

## Requirements *(mandatory)*

### Functional Requirements

**The setting and the off state**

- **FR-001**: The CRM MUST offer a public, platform-wide boolean setting *quote-led mode*
  ("One opportunity per quote"), off by default. It is edited where the CRM's other settings
  are, under the same permission. It is read for the whole platform, not per sales channel.
- **FR-002**: While quote-led mode is on, automatic creation for quotes MUST follow FR-010 whatever
  `crm.auto_create_from_quote_requests` says. The settings screen MUST show that setting as
  included in quote-led mode. While the mode is off, that setting keeps today's behaviour exactly,
  including today's owner rule. The inheritance of FR-015 – FR-019 applies only in quote-led mode
  (Q1).
- **FR-003**: While quote-led mode is off, the CRM, the quote-requests module, the orders module
  and the projects module MUST behave exactly as before this feature: screens, menus, actions,
  API responses, events, stored data and the existing auto-create rules. Two exceptions are
  allowed. New in-process quote events (`rfq.shared.v1`, and any signal CRM needs for FR-010 and
  FR-019) are allowed when nothing consumes them while the mode is off and none is offered to
  outbound webhooks. Unconditional event versions are allowed as AQ-1 decides (amended at analyze,
  A-1, A-9). The new stage kind is not offered (FR-056),
  the trigger mapping is not shown (FR-040), and an empty payer is not shown (FR-016). An
  off-state test MUST prove it, as for a switched-off module (Principle XVII).
- **FR-004**: While the CRM module is switched off, quote-led mode MUST have no effect. No
  opportunity is created, no CRM content appears on the quote page, and nothing is created
  retroactively when the CRM is switched back on.
- **FR-005**: Switching the mode on or off MUST NOT delete, close, reassign or unlink anything.
  When it is switched off, existing pairs stay linked and their opportunities become ordinary
  opportunities. They are listed, worked by hand like any other, and no longer moved by trigger
  mappings. The quote page shows today's sidebar panel and no CRM tabs. When it is switched on
  again, only quotes created afterwards get opportunities. Pairs made earlier are again treated as
  quotes' opportunities (FR-048) (Q7). What was added to such a pair while the mode was off
  (another document, a manual value, a manual close) is kept, and the limits apply from then on
  (amended at analyze, A-10).

**Automatic opportunity per quote**

- **FR-010**: While quote-led mode is on, every quote created afterwards MUST get exactly one
  opportunity, created by the system and linked to that quote only. This covers every creation
  path: customer submission, an operator in the Admin UI (*Save without sharing* and *Create and
  share*), the cross-module command port, an order's *Clone to quote*, and a customer's *Submit
  again* (resubmit) (amended at analyze, A-1).
- **FR-011**: Creation MUST run as the system, whatever the role of the person or module that
  created the quote. It MUST NOT be refused by the operator-facing refusals of FR-030 – FR-036.
- **FR-012**: A quote MUST never get a second opportunity, and a quote's opportunity MUST never be
  linked to a second quote.
- **FR-013**: No backfill. Quotes created before the mode was switched on (or while it was off)
  MUST NOT get an opportunity afterwards (D-3).
- **FR-014**: A quote that cannot get an opportunity (no currency, a failure) MUST still be
  created. The skip or failure MUST be logged with its full detail, and the quote page shows the
  "no sales record" state (User Story 2, scenario 5).
- **FR-015**: The opportunity MUST inherit from the quote at creation: the buyer Organization; the
  contact (the quote's customer account); the payer (empty when the quote's is empty); the
  document currency; the sales channel; the project link (when the projects module is present);
  and every custom-field value whose field exists on opportunities under the same code. Its value
  is computed from its linked documents (FR-018). Its title follows today's pattern
  "<quote number> — <Organization>".
- **FR-016**: The opportunity MUST be able to hold a payer Organization, shown wherever the
  opportunity's Organization and contact are shown to operators. The payer is empty on every
  opportunity not created in quote-led mode, and an empty payer is not shown, so the off state shows
  nothing new.
- **FR-017**: The opportunity's owner MUST be the quote's assigned operator, and MUST follow every
  later reassignment of the quote. In quote-led mode an operator MUST NOT change the owner of a
  quote's opportunity on its own; the server refuses it (Q5). When none is assigned,
  it is the operator who created the quote. When the quote has neither (customer submission,
  *Clone to quote*, a port create with no operator), it is the default assignment rule, as today.
  When the quote's assignee is later cleared, the owner stays as it was.
- **FR-018**: The opportunity's value MUST be computed from its linked documents: the quote, and an
  order placed from it, counted once, never twice (143 FR-100 rules apply). In quote-led mode the
  value MUST NOT be switched to "entered by hand", and a value sent by hand is refused (Q11).
- **FR-019**: When the quote's parties change after creation, the opportunity MUST follow, and
  its history MUST record each change. This covers the contact (199 FR-009a), the buyer on a draft
  (FR-009), a payer re-pick or the one-time fill of an empty payer (FR-009, FR-011, FR-013), and
  an Organization merge (FR-015). The opportunity's project links MUST follow the quote's,
  added and removed alike. Its owner follows FR-017 (Q4, Q5). The title keeps its creation text.
  Each change, and each reassignment under FR-017, MUST reach the opportunity within one minute
  (amended at analyze, A-1).

**One screen**

- **FR-020**: While quote-led mode is on, the quote's admin page MUST show, as record tabs placed by
  the platform's record-tab rule (after the quote's content tabs, before its *History*; amended at
  analyze, A-6), the opportunity's Events (with reminders), Notes, Messages, Attachments and CRM
  history, and every other tab contributed to the opportunity's screen (for example the tasks
  module's) (Q11). The CRM history uses a tab id other than the quote's reserved `history`. Each tab
  behaves as on the opportunity's own screen: the same content, the same permissions (`crm:read`
  to see, `crm:write` to add or change), the same mentions and reminders.
- **FR-021**: Attachments on the quote page are the opportunity's private attachments. An
  operator MAY add any file there, including the customer's original inquiry ("source file"). No
  CRM tab content, attachment or attachment name may ever reach the customer: not the storefront,
  not customer e-mails, not the quote PDF, not the customer API.
- **FR-022**: An operator without `crm:read` MUST see the quote page exactly as without the CRM:
  no tab, panel, heading or empty space.
- **FR-023**: The quote page's CRM sidebar panel MUST, in quote-led mode, show the opportunity's
  stage, owner, value, tags and opportunity custom fields. Tags and custom fields are editable
  there with `crm:write`. It MUST NOT offer *Link to an opportunity* or *Create opportunity*, and
  it does not link to the opportunity record (Q3, Q11).
- **FR-024**: A quote with no opportunity in quote-led mode MUST show no CRM tab. The sidebar panel
  says the quote has no sales record and offers no action.
- **FR-025**: In quote-led mode, a quote's opportunity has no screen of its own for operators, and
  every part of it is reached from the quote page. Tabs come from FR-020. Tags and custom fields
  are in the sidebar panel (FR-023). The title is automatic and not editable. The value is always
  computed (FR-018). The owner follows the quote (FR-017) (Q11).
- **FR-026**: Every operator who can open the quote and holds `crm:read` MUST see its CRM tabs and
  panel. Every such operator with `crm:write` may add or change their content, whatever the CRM's
  own reach rule says about that opportunity. The server MUST enforce the same rule for these
  reads and writes, so the quote's visibility is the gate (Q8). The CRM's own routes keep today's
  checks: CRM permissions and Organization reach. A quote's opportunity always has the quote's
  Organization, so both reach the same operators. The tabs are drawn only for an operator who can
  open the quote (amended at analyze, A-11).

**No manual opportunity**

- **FR-030**: While quote-led mode is on, the Admin UI MUST NOT offer *New opportunity* (menu,
  command palette, Organization card, `/new` route), *Create opportunity* or *Link to an
  opportunity* (order and quote sidebars), or "create an order or a quote from within an
  opportunity".
- **FR-031** *(derived, R-3)*: While quote-led mode is on, the server MUST refuse an operator's request to create
  an opportunity, to link an order or a quote to one, or to unlink one, with a message that sales
  records follow quotes in this installation. Nothing is written. System creation (FR-011) and the
  automatic join of an order placed from the quote are not refused. Deleting a quote's opportunity
  MUST be refused too, whatever the permission. A classic opportunity is deleted as today (amended
  at analyze, A-5).
- **FR-032**: While quote-led mode is on, the separate *Opportunities* list MUST NOT be in the
  menu or the command palette. The board MUST stay, in the menu and the palette, as *Quotes
  board*. Analytics and the calendar stay. Every place that shows a quote's opportunity MUST name
  the quote (number, buyer) and lead to the quote's page. This covers
  board cards, analytics drill-downs, calendar events, the opportunity panels on the Organization
  card and the order, deep links `/opportunities/:id` and mentions (Q3). The cards, the analytics,
  the calendar and the two panels name it "Quote #2", with the number once and without the
  opportunity's own number. A classic opportunity (not created in
  quote-led mode) MUST stay workable as today. It is shown on the board, its places lead to its
  own screen, and it may be moved, closed and edited by hand. FR-045 and FR-025 do not apply to it
  (Q13). It may not be created or linked anew (FR-030, FR-031). For an operator who may not open
  quotes, a place that would lead to a quote's page shows the quote's number as plain text,
  without a link (amended at analyze, A-4).
- **FR-032a**: In quote-led mode, a project's linked records MUST list a quote's opportunity only
  as its quote, with no separate row. A classic opportunity linked to the project is listed as
  today (Q14).
- **FR-033**: Quote-led mode MUST NOT change `crm.auto_create_from_orders` or how it is applied.
  When a deployment has it on, an order not placed from a quote creates a classic opportunity as
  today (Q13). An order placed from a quote joins the quote's opportunity, as today (R-4).
- **FR-034**: The CRM workflow configuration (stages, order-status mapping, trigger mapping, tags,
  board card) MUST stay available to `crm:configure` in quote-led mode.
- **FR-035**: Every refusal of FR-031 MUST be covered by a test that sends the request directly,
  not only by the absence of a button.
- **FR-036**: An opportunity created before the mode was switched on keeps its links. FR-031
  refuses only new links and unlinks.

**Stages driven by the quote**

- **FR-040**: While quote-led mode is on, the CRM MUST offer a **trigger mapping** in its workflow
  configuration (`crm:configure`), built like the order-status mapping: one row per quote trigger,
  each mapped to at most one stage or to nothing. While the mode is off, the trigger mapping is not
  shown, and stored mappings are kept.
- **FR-041** *(R-2, R-7 derived)*: The built-in quote triggers MUST be:
  - *shared with the customer*: a draft is shared (FR-050), or the first response is sent to a
    customer-submitted request or a *Clone to quote* request (Q9). Fires once per quote.
  - *accepted*: the customer accepts, or an operator approves a customer request.
  - *converted to an order*: an order is placed from the quote.
  - *rejected by the customer*.
  - *cancelled by an operator*: a quote the customer has seen (shared, or with a first response).
    An operator's cancel of a customer request that has had no first response is also this
    trigger (AQ-2 = A).
  - *draft discarded*: an operator cancels a draft that was never shared (Q10).
  - *expired*.

  Rejected, cancelled and draft discarded MUST be separate triggers, though today's
  `rfq.canceled.v1` covers all three.
- **FR-042**: When a mapped trigger happens to a quote whose opportunity was created in quote-led
  mode, the opportunity MUST move to the mapped stage as the system. The transition's cause names
  the quote trigger (a new cause alongside `manual`, `order_status` and `system`), and the history
  names the quote. An unmapped trigger moves nothing.
- **FR-043**: A transition the workflow does not permit MUST be skipped and recorded on the
  opportunity with the reason. A closed opportunity MUST NOT be reopened or moved again by a
  trigger. Both rules are the order-status mapping's (143 User Story 2).
- **FR-044** *(derived, R-6)*: A transition into a lost stage caused by *rejected* or *cancelled* MUST record the
  quote's rejection or cancellation reason text as the lost reason. With no reason given, the lost
  reason names the trigger. The transition MUST also record which trigger caused it, so that a
  later reason dictionary can classify past and future lost reasons without changing their history.
  The customer's text stays inside the CRM. For a trigger move caused by the customer, no outbound
  event carries it: v2 sends an empty reason and a reason code, and v1 sends an empty reason
  (SEC-1 = A; the v1 half derived). Operator-entered reasons are sent as today.
- **FR-045**: While quote-led mode is on, an operator MAY move a quote's opportunity only between
  open stages (board drag, "move to", the sidebar). Moving into or out of a won, lost or *closed
  (not lost)* stage MUST be refused for operators, with a message that the quote's progress sets
  that stage. Only the system sets closing stages for these opportunities.
  *(Amended 2026-12-29, owner)*: the open stage the `shared` trigger is mapped to is the system's as
  well: an operator's move into it MUST be refused, with a message saying what sets it.
- **FR-046**: Where the quote trigger mapping and the order-status mapping both apply to one
  opportunity (an order placed from the quote has joined it), either MAY move it while it is open.
  The first closing stage reached by either is final: neither mapping moves a closed opportunity
  again (Q2).
- **FR-047**: Another module or a later feature MUST be able to add a quote trigger. It appears in
  the trigger mapping and is applied like the built-in ones. The planned "superseded by a new quote
  derived from this one" trigger is the first expected (D-8). It is not built here.
- **FR-048** *(derived, R-5)*: Trigger mappings MUST NOT move opportunities that were not created
  in quote-led mode, including a classic opportunity linked to a quote before the mode was on.
- **FR-049**: The first time quote-led mode is switched on, the CRM MUST add whatever of this
  default set is missing, and only once per installation:
  - stages *Shared* (open), *Won* (won), *Lost* (lost), *Expired* (lost), *Superseded* (closed,
    not lost) and *Discarded* (closed, not lost);
  - the trigger mapping shared → Shared, accepted → Won, converted to an order → Won, rejected →
    Lost, cancelled → Lost, draft discarded → Discarded, expired → Expired.

  Seeding MUST NOT rename, re-kind, reorder or delete an existing stage, MUST NOT overwrite an
  existing mapping row, and MUST leave the start stage as it is. It MUST also add each missing
  workflow transition from every open stage to each mapped target and to *Superseded*, so that the
  seeded mapping can apply. It never removes or changes a transition (amended at analyze, A-3). *Superseded* is seeded unmapped,
  for the later trigger of FR-047. Switching the mode off and on again MUST NOT seed again. Stage
  names are seeded in English and Polish (Q6).

**The `rfq.shared.v1` event**

- **FR-050**: The quote-requests module MUST emit `rfq.shared.v1` when a quote is shared (*Share*
  and *Create and share*), after the share is committed. The event carries at least the quote, its
  Organization, who shared it, and when. It is emitted whatever the CRM's mode, and also when the
  CRM is absent.
- **FR-051**: A refused share (spec 192 FR-027, spec 199 FR-004b, FR-012) MUST NOT emit it.
- **FR-052**: `rfq.shared.v1` is an in-process domain event. Offering it to outbound webhooks is
  not part of this feature.

**The stage kind *closed (not lost)***

- **FR-053**: A stage MAY have the kind *closed (not lost)*, beside open, won and lost. Such a stage
  closes the opportunity, as won and lost do (it leaves the open pipeline, records the closing time,
  pauses reminders).
- **FR-054**: CRM analytics MUST count an opportunity in a *closed (not lost)* stage neither as won
  nor as lost, in every existing figure that splits by outcome. It is counted only as closed. No new
  report is added (amended at analyze, A-7; the earlier text named reports CRM does not have).
- **FR-055**: The CRM's published status events and APIs MUST be able to report the new kind in
  `fromKind` / `toKind`. This is done through new event versions `.v2`, emitted beside v1 whatever
  the mode. v1 keeps open, won and lost, and reports a *closed (not lost)* stage as lost (AQ-1 = A).
- **FR-056**: The stage editor MUST offer the kind *closed (not lost)* only while quote-led mode is
  on. A stage that already has the kind keeps it, and still behaves as FR-053 – FR-054 say, after
  the mode is switched off (Q12).

### Key Entities

- **Quote-led mode**: a platform-wide CRM setting, off by default.
- **Quote's opportunity**: an opportunity created by the system for exactly one quote in
  quote-led mode. It is marked so that the CRM can tell it from a classic opportunity (FR-048). It
  inherits buyer, contact, payer, currency, sales channel, project, owner and custom fields from
  the quote.
- **Opportunity payer**: a new, optional Organization on an opportunity (FR-016).
- **Quote trigger**: a named event in a quote's life that can move its opportunity. The set is
  built-in plus registered (FR-041, FR-047).
- **Trigger mapping**: quote trigger → stage, at most one stage per trigger, admin-editable.
- **Stage kind *closed (not lost)***: a fourth stage kind, closing but neither won nor lost.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In quote-led mode, 100% of quotes created after the switch, on every creation path,
  have exactly one opportunity, and no opportunity has more than one quote.
- **SC-002**: An operator records an event, a note, a message and a private attachment for a quote
  without leaving the quote's page.
- **SC-003**: In quote-led mode, no operator action, in the UI or sent directly, creates or links an
  opportunity.
- **SC-004**: For every mapped trigger, the opportunity is in the mapped stage within the same
  minute as the trigger, with the trigger named in its history.
- **SC-005**: With the mode off, the CRM's and quote requests' existing acceptance tests pass
  unchanged.
- **SC-006**: 0 CRM attachments or notes reach a customer or a quote PDF.

## Assumptions

- "Operator" is an admin user holding the quote-handling permission (`rfqs:handle`), as in 192 and
  199. CRM tabs additionally need `crm:read` / `crm:write` (FR-020).
- There is one platform-wide workflow. In quote-led mode it is used by quotes' opportunities, and
  by any classic opportunity that exists from before the switch.
- The "source file" is an ordinary private CRM attachment. No special attachment type, label or
  limit is introduced. The owner may still ask for one.
- The UI keeps the word "Opportunity" (pl "Szansa sprzedażowa") wherever it still appears. Renaming
  it is a separate public feature, instance translation overrides (D-10).
- The customer-facing quote, its e-mails and its PDF are unchanged by this feature.
- A failed or skipped auto-create is logged with its full detail.

## Amendment of 143

`specs/143-crm-sales-opportunities/` is amended as follows. When this feature is accepted, a dated
line under each affected statement in 143's spec records the change. Nothing else in 143 is edited.

- *Vocabulary*, Opportunity Status ("Each Status is *open*, *won* or *lost*"): a fourth kind,
  *closed (not lost)*, is added (FR-053 – FR-056). It is offered only while quote-led mode is on
  (Q12).
- In quote-led mode only: User Story 10 (create an order or a quote from within an opportunity)
  and the create and link actions of User Story 17 are withdrawn (FR-030, FR-031). The
  navigation rule FR-071 (every CRM screen reachable from the navigation) is narrowed by FR-032:
  the list is withdrawn and the board is renamed *Quotes board*. User Story 9's quote-request
  auto-create is replaced by FR-010 while the mode is on (FR-002).
- With the mode off, 143 is unchanged.

## Out of Scope

- Renaming "Opportunity" to "Quote" in UI strings. This is a separate public feature, instance
  translation overrides (D-10).
- A quote change-request status, and a dictionary of lost or cancellation reasons. FR-044 leaves
  the hook.
- The "superseded by a new quote derived from this one" trigger, and the "new quote based on this
  one" feature it belongs to. FR-047 and FR-053 leave room for both.
- Creating quotes from a project or a customer card.
- Any change to opportunities for orders without a quote. `crm.auto_create_from_orders` is
  untouched (FR-033).
- Backfilling opportunities for existing quotes (D-3).
- Migration from external CRM or quoting systems.
- Offering `rfq.shared.v1` to outbound webhooks (FR-052).

## Open Questions

Q1 – Q12 were answered by the owner on 2026-12-08 (*Clarifications*, round 1). Each answer was the
recommended option. They are kept here for traceability, with the answer.

- Q1 relation to `crm.auto_create_from_quote_requests` → **A**. Q2 quote triggers versus the
  order-status mapping → **A**. Q3 what stays visible → **A**. Q4 parties and project after
  creation → **A** (follow). Q5 owner on reassignment → **A** (follow). Q6 seeding → **B**. Q7 mode
  switched off → **A**. Q8 who sees the tabs → **A**. Q9 first response → **A**. Q10 draft
  cancelled → **B**. Q11 content without a tab → **A**. Q12 new kind while off → **A**.

Round 2, answered by the owner on 2026-12-08: R-4 → **A** (the mode does not touch
`crm.auto_create_from_orders`), Q13 → **A** (classic opportunities stay workable as today), Q14 →
**A** (a project lists the quote only).

Analyze questions, answered by the owner on 2026-12-08 (AQ-1 → A, AQ-2 → A, with SEC-1 → A). No
question is open.

- **AQ-1 — How the new stage kind reaches webhook subscribers** (FR-055, plan research R-01).
  Existing webhook events (`crm.opportunity.status_changed.v1`, `crm.opportunity.closed.v1`) know
  only open, won and lost.
  A: Add new versions (`.v2`) that carry the new kind and the new cause, emitted beside v1 whatever
  the mode. v1 keeps its vocabulary, so a closed (not lost) deal appears to v1 subscribers as
  *lost*, for example a discarded draft. This is additive: no subscriber breaks, and a subscriber
  opts into v2.
  B: Change v1 in place, ruled as a breaking change with an upgrade note. There is one vocabulary,
  but every existing subscriber must accept the new value.
  *Recommendation: A.* Also note: v2's reason can carry the customer's own rejection text to the
  seller's webhook endpoint (FR-044). v1 carried only operator text.
- **AQ-2 — An operator cancels a customer request that was never answered** (FR-041). It is not a
  draft (drafts are operator quotes), and the customer never saw an offer.
  A: The *cancelled* trigger, so lost. The customer asked and the seller declined.
  B: The *draft discarded* trigger, so closed (not lost), and kept out of loss figures.
  C: A trigger of its own, *request declined*, mapped by the administrator, unmapped by default.
  *Recommendation: A* (it is what the plan built).

### Derived rules

These rules are not owner decisions. The product owner derived them from the decisions above and
from the code. R-1, R-2, R-3, R-5, R-6 and R-7 were put to the owner on 2026-12-08, who raised no
objection, and they stand. R-4 was answered as an owner question: the mode does not touch
`crm.auto_create_from_orders` (FR-033).

- R-1: the cross-module command port is a creation path (FR-010). The port runs the operator's
  create Command (192 FR-036).
- R-2: an operator's approve of a customer request counts as *accepted* (FR-041, as 199 hole 3).
- R-3: in the mode, operators' manual link and unlink are refused by the server, not only hidden
  (FR-031). Otherwise 1:1 can be broken.
- R-5: a quote linked to a classic opportunity before the mode was on keeps that pair, and trigger
  mappings move only opportunities created in the mode (FR-048, *Edge Cases*).
- R-6: the lost reason is the quote's rejection or cancellation text, or names the trigger when
  there is none. The trigger is recorded for a later reason dictionary (FR-044).
- R-7: rejected, cancelled and draft discarded are separate triggers (FR-041).
