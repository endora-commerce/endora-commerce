# Feature Specification: New quote based on an existing one, and the base-document chain

**Feature Branch**: `feat/219-quote-base-document`
**Created**: 2026-12-15
**Status**: Implemented and accepted by the product owner on 2026-12-22, after the owner's acceptance
walk and fix round 3. Clarified 2026-12-16 (*Clarifications*). No question is open; Q1 – Q11 and
Q-A – Q-C are answered and DR-1 – DR-11 accepted; DR-12 is a default told to the owner.
**Input**: A business that does not rework quotes: every material change of terms is a **new**
Quote Request linked to the previous one through a *base document* reference, and both the sales
representative and the customer must be able to follow that chain. User story: as a sales
representative I want to create a new quote based on a previous one and see, in its history, a link
to the base quote, so that it is clear what was agreed before. Acceptance: given quote A, when the
representative picks *New quote based on this one*, quote B is created with A's lines and base
document = A; given quote B, when the customer or the representative opens its history, they see a
link to A.

## Context

Measured on `origin/master` `eecfc594df` (2026-12-16). Module paths are relative to
`packages/modules/`.

- **What already ships and is not rebuilt here.** Quote history with actor, moment and what changed
  (lines, quantities, prices before and after, the customer's proposed price, groups, validity), in
  English and Polish (`specs/146-quote-request-pricing-history/`,
  `quote_requests/src/backend/services/history/history-projection.ts`); the reference price beside
  the customer's proposed price and the per-Organization / per-account negotiation lock
  (`quote_requests/src/backend/services/negotiation-policy-service.ts`); revisions within one Quote
  Request (`rfq-revision-service.ts`). A revision changes the same document; this feature is about a
  **new** document.
- **Statuses.** Six: `Created from admin`, `Pending`, `Approved`, `Completed`, `Canceled`,
  `Expired` (`packages/contracts/src/quote-requests.ts`, `QuoteRequestStatus`). None means
  "replaced by another quote". Orthogonal to the status, an operator-created quote is **unshared**
  (a draft the customer cannot see) until shared (`specs/192-quote-request-draft-share/` FR-001 –
  FR-005, FR-012); its validity is counted from the share using the store's default number of days
  (192 FR-030 – FR-032).
- **The customer's *Submit again* is the closest existing mechanism.**
  `POST /api/v1/quote-requests/:id/resubmit` (`quote_requests/src/backend/routes.customer.ts`,
  `RfqService.resubmit` in `services/rfq-service.ts`, Command `quote_request.resubmit` in
  `commands/quote-request-buyer-commands.ts`) creates a **new** `Pending` request from the source's
  lines: product, variant, quantity and the customer's line note, in the source's order. It copies
  no groups (`specs/159-quote-request-item-groups/` FR-026), no packaging and no proposed price;
  reference prices are captured afresh; the currency is the source's; the default party rule applies
  as for a new quote (`specs/199-quote-request-parties/` FR-011). The new request's `created` entry
  carries the source's id (`sourceRfqId`), a `re-submitted` entry names both, and
  `rfq.resubmitted.v1` names both after commit. It works on a quote in any status the customer can
  see, within their own Organization. **The source is not written**: nothing on it points forward. The admin history shows the source as the first 8
  characters of its id, as plain text, not a number and not a link
  (`quote_requests/src/admin/pages/RfqHistory.tsx`, `relatedRequest`); the storefront history shows
  a *re-submitted* entry with no visible reference, though the customer API's event payload carries
  the raw ids.
- **An order's *Clone to quote*** (`orders/src/backend/services/order-clone-to-quote-service.ts`)
  creates a customer-owned request from an order's lines. Not a quote-to-quote relation.
- **No admin action creates a Quote Request from another Quote Request.** The admin quote screen
  (`quote_requests/src/admin/pages/RfqDetail.tsx`) offers actions such as Modify, Approve and Cancel,
  and none of them copies or derives a quote; the create screen (`RfqCreatePage.tsx`) is opened empty or with an
  origin, an Organization and a customer account (`specs/207-new-quote-entry-points/`). No quote
  stores a reference to a base quote.
- **Line content a quote can carry today**: product, variant, packaging, quantity, the customer's
  line note, the representative's line description (`specs/208-quote-line-editing/` FR-001),
  proposed, agreed and reference prices, discount, group, position, separators (208 FR-020).
  Quote level: Organization, contact, branch, payer (199), currency, sales channel, header note,
  validity, assignee, custom fields, Project link. A Quote Request has no file attachments of its own (the
  only attachment is its generated PDF on an e-mail).
- **Permission.** Creating and handling quotes in the Admin UI is `rfqs:handle`.
- **What a status blocks today.** Accept and reject need `Pending` or `Created from admin`; a basket
  is seeded only from `Approved`; the operator's cancel and modify need `Pending` or
  `Created from admin`, so an accepted quote cannot be cancelled. Order placement re-reads the quote
  and refuses a basket at its agreed prices unless the quote is `Approved` or `Completed`
  (`orders/src/backend/domain/quote-commitment.ts`). The expiry sweep touches only `Pending` and
  `Created from admin`. An order completes its quote *after* the order commits, from any status
  (`quote_requests/src/backend/services/order-completion-reactor.ts`).
- **Sharing** is one Command under a lock on the quote's row, all or nothing, refusable by another
  module, not reversible (`quote_requests/src/backend/commands/share-command.ts`). *Create and
  share* is a create followed by that share; when the share is refused the quote stays a draft.
- **Quote-led CRM is on master** (`specs/209-quote-led-crm/`), off by default. In that mode every new
  quote gets its own opportunity on every creation path (209 FR-010) and quote triggers move it
  through a mapping. Another module can add a trigger: `quoteTriggerRegistry.register` and
  `opportunityCommandPort.applyQuoteTrigger` exist (209 FR-047). A trigger moves only opportunities
  created in the mode (209 FR-048) and never a closed one (209 FR-043). The first switch-on seeds a
  *Superseded* stage (closed, not lost) and the transitions to it, but no mapping, once (209 FR-049;
  `crm/src/backend/domain/quote-led-seed.ts`). The periodic catch-up of missed triggers covers the
  built-in triggers only. 209 leaves this feature's action and its trigger to a later feature (D-8).

## Vocabulary

| Term | Meaning |
| --- | --- |
| **Base quote** | The Quote Request a new one was derived from (A). |
| **Derived quote** | A Quote Request created by *New quote based on this one* (B). It is a new document with its own number, status, revisions and history. |
| **Base-document link** | The stored reference from a derived quote to its base quote. Set once, at creation; never edited by hand. |
| **Superseded** | A new closed quote status: replaced by a derived quote; neither cancelled, expired nor lost. |
| **Supersede choice** | Stored on a derived quote while it is a draft: *close the base quote when this one is shared* (preselected) or *keep the base quote open*. |
| **Open quote** | `Created from admin`, `Pending` or `Approved`. Every other status is closed. |
| **Chain** | The quotes connected by base-document links, read in either direction: a quote's base quote and its derived quotes. |

## Clarifications

### Session 2026-12-16

- Q1: What happens to the base quote? → A: The representative decides when creating the derived
  quote; preselected: supersede the base quote (closed, neither cancelled nor lost); they may keep
  it open. It closes when the derived quote is **shared**, not when it is created; until then it
  stays valid and orderable. A discarded draft closes nothing.
- Q1a: What if the base quote is already converted, rejected, cancelled or expired at the share? →
  A: It keeps its status; only the link is added.
- Q2: Which quotes allow derivation? → A: Any status, shared or not; any number of derived quotes.
- Q3: What is copied beyond the lines? → A: Agreed prices and discounts (not the customer's proposed
  prices), groups, header note (only one an operator wrote), custom-field values and the Project link. The assignee is the
  deriving representative.
- Q4: Who may derive? → A: Administrators only. A customer's "ask for changes" is a later feature.
- Q5: What does the customer see on the base quote? → A: A link to the derived quote and a history
  entry, once it is shared. No extra notice.
- Q6: The customer's *Submit again*? → A: It sets the same base-document link, with links both ways.
  It never closes the source; its pricing and copy rules stay as today.
- Q7: When does the CRM trigger fire? → A: When the base quote is closed as superseded.
- Q8: Default mapping of the trigger? → A: Only where quote-led mode has not been switched on yet.
- Q9: Changing the buyer Organization of a derived draft? → A: Refused while it has a base quote.
  Widened by Q-B.

Asked during planning, answered by the owner 2026-12-16:

- Q-A: How is the new status released, since published code may list every status? → A: In two steps.
  Release 0.116.0 only announces that the set of statuses may grow; this feature ships in the next
  release (FR-041).
- Q-B: May a quote that has derived quotes change its buyer Organization? → A: No, like the derived
  quote itself (FR-009).
- Q-C: Are reference prices captured on the derived quote, although other operator-created quotes have
  none? → A: Yes. Its shown discount may then differ from the base quote's (FR-004, FR-006). This
  narrows Q3: the agreed price is copied exactly, the discount is not.

### Derived rules (product owner; DR-1 – DR-11 accepted by the owner, 2026-12-16)

They follow from the answers, from existing behaviour or from repository conventions.

- DR-1: *Superseded* is a new, seventh, final quote status. Reusing *Canceled* would report the
  quote as cancelled, and as lost in the CRM (FR-050).
- DR-2: An accepted but not yet ordered quote (`Approved`) counts as open, so it is superseded too:
  it is the only orderable status, and Q1 says the quote is orderable only until the share (FR-051).
- DR-3: If the customer accepts the base quote after the representative confirmed the share, the
  share stops and asks again. A fresh acceptance is never closed silently (FR-055).
- DR-4: An order already placed from the base quote wins: the quote is treated as completed and is
  not superseded (FR-056).
- DR-5: The supersede choice can be changed on the draft until it is shared, and the share
  confirmation states it (FR-053).
- DR-6: Superseding is final. If the derived quote is later cancelled, rejected or expires, the base
  quote is not reopened; the representative derives a new quote from either (FR-057).
- DR-7: With the CRM on but quote-led mode off, the derived quote does not join the base quote's
  opportunity (FR-034).
- DR-8: On the customer's side both history entries appear at the moment of the share, because the
  customer never sees history from before it (192 FR-012) (FR-021, FR-022).
- DR-9: A customer who may open the base quote but not the derived one still sees the status
  *Superseded*, with no number or link (FR-023).
- DR-10: Requests already resubmitted before this feature get the link from their recorded source
  (FR-024).
- DR-11: The Project link is made only if the representative may make it; otherwise the quote is
  created without it and they are told, unless they may not see that Project; then nothing is said
  (FR-004).
- DR-12 (told to the owner as a default; may be vetoed): if *Submit again* would create a request in
  another Organization than its source's, for example for a head-office contact on a branch's quote,
  the request is created as today, without a link (FR-024). Today such a contact is refused as if the
  quote did not exist, and this feature does not change that; the rule guards the link.
- Earlier defaults that stand: validity counts from the derived quote's own share (FR-005); parties
  are prefilled under 199's rules (FR-004); nothing is stored until save (FR-002); unusable lines
  are left out and named (FR-010).

## User Scenarios & Testing *(mandatory)*

Stories 1, 2, 3 and 5 are the quote side and work whatever the CRM's state. Story 4 adds only the CRM
reaction and applies while quote-led mode is on.

### User Story 1 — The representative starts a new quote from an existing one (Priority: P1)

A sales representative looks at quote A, whose terms have to change materially. Instead of revising
A, they pick *New quote based on this one*. A new quote B opens with A's customer and lines already
in it. They adjust it and save it as an unshared draft or create and share it, exactly as with any
quote they create. B records A as its base document.

**Why this priority**: It is the request's core: without it no chain exists.

**Independent Test**: On quote A with three lines, a group and a separator, use the action, change
one quantity, save. A new Quote Request B exists, unshared, with A's lines (one changed), its own
number, and A as its base document. A is unchanged.

**Acceptance Scenarios**:

1. **Given** quote A and a representative holding `rfqs:handle` who may open A, **When** they pick
   *New quote based on this one*, **Then** the quote create screen opens with A's buyer
   Organization, contact, branch, payer, currency and lines filled in, and names A as the base
   quote.
2. **Given** that screen, **When** the representative saves (*Save* or *Create and share*),
   **Then** a new Quote Request B is created with its own number, base document = A, and the
   content of the screen at save time; **and** saving alone leaves A's status, lines, prices,
   validity and revision number unchanged. (*Create and share* then shares B, User Story 5.)
3. **Given** that screen, **When** the representative leaves it without saving, **Then** nothing is
   created and nothing is recorded on A.
4. **Given** a representative who may not open A (outside their assignment scope or Organization
   reach), **Then** the action is not offered and a direct request to derive from A is refused as
   if A did not exist.
5. **Given** B was saved unshared, **Then** it behaves as any unshared quote: invisible to the
   customer, never expired automatically, shared with the existing *Share* action
   (192 FR-001 – FR-006, FR-020).
6. **Given** A has agreed prices, customer-proposed prices, groups, a header note an operator
   wrote, custom-field values and a Project link, **When** B is created unchanged, **Then** B has all of
   them except the proposed prices, and its assignee is the deriving representative. The agreed prices
   are equal; the shown discount follows from B's own reference price and may differ.
7. **Given** A is cancelled, expired, completed, superseded or an unshared draft, or already has
   derived quotes, **Then** the action is offered and works the same.
8. **Given** B is an unshared draft with a base quote, **When** the representative changes its buyer
   Organization, **Then** it is refused with a message to start a new quote; B is unchanged. The same
   holds for A once it has a derived quote, and for both quotes of a *Submit again* pair. **Given** they
   may not open the quote, **Then** the answer is the one for a quote that does not exist.

---

### User Story 2 — The representative sees the chain on both quotes (Priority: P1)

On B's screen the representative sees *Based on A* as a link to A. On A's screen they see the quotes
derived from it, each as a link with its number and status. Both histories record the derivation.

**Why this priority**: The request's second half and its acceptance criterion: what was agreed
before must be one click away.

**Independent Test**: After User Story 1, open B: the header shows *Based on* A with a working link,
and the history's creation entry names A as a link. Open A: a *Derived quotes* list shows B with its
status, and A's history has an entry *Quote B created based on this quote*, with actor and moment.

**Acceptance Scenarios**:

1. **Given** B derived from A, **When** a representative opens B, **Then** B's screen shows its base
   quote by number and status as a link to A's screen.
2. **Given** B derived from A, **When** a representative opens A, **Then** A's screen lists every
   quote derived from A, by number and status, each a link.
3. **Given** B derived from A, **When** a representative opens B's history, **Then** the creation
   entry says it was created based on A, with A's number as a link.
4. **Given** B derived from A, **When** a representative opens A's history, **Then** it has an
   entry "quote B created based on this quote", naming the representative, the moment and B's
   number as a link.
5. **Given** a representative who may open B but not A (or A but not B), **Then** the quote they
   may not open is shown neither as a link nor by number; the screen says only that a related
   quote exists outside their reach.

---

### User Story 3 — The customer follows the chain in their account (Priority: P1)

A customer who received B sees on it, and in its history, that it is based on A, with a link to A.
On A they see that a newer quote B was made from it. They never see a derived quote that has not
been shared with them.

**Why this priority**: The request names the customer explicitly: both sides must see what was
agreed before.

**Independent Test**: Derive B from A as an unshared draft. In the customer's account, A shows no
trace of B. Share B. B shows *Based on A* with a link; A shows *Newer quote: B* with a link; both
histories show the entries.

**Acceptance Scenarios**:

1. **Given** B derived from A and not yet shared, **When** the customer opens A (detail, history,
   list), **Then** nothing about B is visible: no link, no number, no count, no history entry, no
   notification. The same holds for every read the customer has (API included).
2. **Given** B has been shared, **When** the customer opens B, **Then** B's detail and history show
   that it is based on A, with A's number as a link, provided the customer may open A.
3. **Given** B has been shared, **When** the customer opens A, **Then** A shows B (number, status)
   as a link, and A's history shows that a newer quote B was made from it.
4. **Given** a customer user who may open B but not A (another account's quote under an
   account-only view), **Then** B shows no link and no number of A.
5. **Given** the customer uses *Submit again* on A, a quote of their own
   Organization, in any status including *Superseded*, **Then**
   the new request names A as its base quote, both show links to each other at once (on the
   storefront and in the Admin UI), and A's status does not change.

---

### User Story 4 — The base quote's sales opportunity closes as superseded (Priority: P2, quote-led mode)

In quote-led mode every quote has its own opportunity. When a quote is closed as superseded, its
opportunity should leave the open pipeline as *Superseded*, neither won nor lost, so that conversion
is counted per quote and repeated renegotiation is visible.

**Why this priority**: Valuable for sales reporting; the quote side works without it.

**Independent Test**: On an installation where quote-led mode was never on, switch it on. Share A,
derive B, share B with the preselected choice. A's opportunity is in *Superseded*, not counted as
lost; B has its own opportunity.

**Acceptance Scenarios**:

1. **Given** quote-led mode on, **When** B is derived from A and saved, **Then** B gets its own
   opportunity (209 FR-010) and A's opportunity does not move.
2. **Given** the trigger is mapped, **When** A is closed as superseded, **Then** A's open
   opportunity moves to the mapped stage as the system, its history naming the trigger and quote A.
3. **Given** the representative kept A open, or A was already closed when B was shared, **Then** the
   trigger does not fire.
4. **Given** the trigger is unmapped, **Then** A is still closed and its opportunity stays where it
   was (209 FR-042).
5. **Given** A's opportunity is already closed, for example *Won* because the customer accepted A,
   **Then** it does not move (209 FR-043; Q10).
6. **Given** quote-led mode had been switched on before this feature was installed, **Then** the
   trigger is listed in the mapping, unmapped, and no existing mapping row changes.
7. **Given** quote-led mode or the CRM off, **Then** A is closed as superseded all the same and the
   CRM records nothing.

---

### User Story 5 — Sharing the new quote closes the one it replaces (Priority: P1)

When the representative derives B from an open quote A, the create screen asks what happens to A.
*Close A when this quote is shared* is preselected; *Keep A open* is the alternative. Nothing happens
to A until B is shared. At that moment A becomes *Superseded* and the customer can no longer accept
or order it.

**Why this priority**: It is the default outcome of every derivation. Without it the customer could
still order the old terms.

**Independent Test**: With the CRM off, share A, derive B with the default choice, save. The customer
can still accept A. Share B. A is *Superseded* for both sides, and accepting or ordering it is
refused. Repeat with *Keep A open*: both quotes stay usable.

**Acceptance Scenarios**:

1. **Given** A is open, **When** the create screen opens for B, **Then** the choice is shown with
   *Close A when this quote is shared* preselected. **Given** A is already closed, **Then** no choice
   is shown.
2. **Given** B is a draft set to close A, **When** the customer accepts, or orders from, A, **Then**
   it works as today.
3. **Given** B is a draft set to close A, **When** B is shared, **Then** B becomes visible and A
   becomes *Superseded* together. If the share is refused for any reason, neither happens.
4. **Given** *Keep A open*, **When** B is shared, **Then** A keeps its status and validity; the
   customer can order from either quote.
5. **Given** B is discarded without being shared, **Then** A is unaffected.
6. **Given** A was completed, cancelled, rejected, expired or superseded before B is shared, **Then**
   B is shared, A keeps its status, and the links appear.
7. **Given** the customer accepted A after the representative opened the share confirmation, **When**
   they confirm, **Then** the share is refused with a message saying so; they may confirm again or
   choose to keep A open.
8. **Given** the customer put A into a basket before B was shared, **When** they place the order
   afterwards, **Then** it is refused at A's prices, as for any withdrawn quote.
9. **Given** drafts B and C both set to close A, **When** B and then C are shared, **Then** B's share
   closes A and C's adds only its link. B is not affected by C.

---

### Edge Cases

- **The base quote is itself an unshared draft.** Derivation is allowed. If B's share closes it, it
  becomes *Superseded* without ever having been visible; the customer sees no trace of it on B.
- **The base quote has a revision awaiting the customer, or is being edited.** It is superseded like
  any open quote; the pending acceptance ends, and a save based on the older version is refused as a
  concurrent change.
- **The base quote's validity date has passed but its status is still open.** It is superseded.
- **Deriving from a derived quote.** Allowed: B may be the base of C. Each screen shows only its
  direct base and its direct derived quotes; the chain is walked link by link.
- **A line's product is no longer available** to the representative (deleted, or not visible to the
  admin's role). That line is left out of the new quote and the screen tells the representative
  which lines were left out. An archived product is handled as the create screen handles it today.
- **A's contact or payer is no longer eligible.** The prefilled party is dropped and the
  representative picks another under 199's rules; the buyer Organization stays A's; sharing is refused as today
  (192 FR-027 for the customer account, 199 for the payer) while it is unresolved.
- **A line of A has no agreed price.** It is copied without one; B cannot be shared until it is
  priced (192 FR-026).
- **Organizations merged.** When A's and B's Organization is merged into another, the link follows
  both quotes (they move together under the existing merge reassignment).
- **B is cancelled or discarded.** The link stays and both screens keep showing it, with B's status.
- **Two representatives derive from A at the same time.** Two derived quotes exist; neither
  derivation is refused because of the other. The first share set to close A closes it.
- **Negotiation lock.** B takes its own Organization's / account's current negotiation policy, not
  A's.

## Requirements *(mandatory)*

### Functional Requirements

**Deriving a quote (User Story 1)**

- **FR-001**: The admin Quote Request screen MUST offer *New quote based on this one* to an
  administrator who holds `rfqs:handle` and may open the quote. It MUST be refused server-side for
  anyone else, answered as if the base quote did not exist.
- **FR-002**: The action MUST open the existing quote create screen prefilled from the base quote,
  showing which quote is the base. The screen MUST also show carried variant and packaging
  (read-only), line note, description (editable) and separators (removable). Nothing is stored until
  the representative saves; leaving the screen creates nothing and records nothing on the base
  quote.
- **FR-003**: Saving MUST create a new Quote Request through the same create path as any
  operator-created quote (*Save* stores it unshared, *Create and share* then shares it,
  192 FR-001, FR-020), with its own number and with its base-document link set to the base quote.
  The link, the supersede choice and the creation are one write. When the share that follows
  is refused, the quote stays a draft with its link and choice.
- **FR-004**: The prefill MUST copy from the base quote the buyer Organization, contact, branch and
  payer (subject to 199's eligibility rules at the time of derivation), the currency, the sales
  channel, and every line with product, variant, packaging, quantity, the customer's line note, the
  representative's line description, agreed price, group and position, plus separators, the header
  note and the custom-field values the representative may write. The header note MUST be copied only
  when an operator wrote the text it holds: customer remarks share the field, and the new quote would
  give them back as the operator's note. The customer's proposed prices MUST
  NOT be copied. The agreed price is copied exactly; the shown discount follows from the derived
  quote's own reference price and may differ. If the sales channel changes the currency, copied
  prices MUST be cleared and the representative told. The assignee MUST be the deriving
  representative. The base quote's Project link MUST be made on the new quote through the Projects
  module's own link Command, under its rules (207 FR-006 – FR-009); when it cannot be made, the
  quote is still created and the representative is told, unless they may not see that Project; then
  nothing is said.
- **FR-005**: The derived quote MUST start with the store's default validity, counted from its own
  share (192 FR-030 – FR-032), never with the base quote's date.
- **FR-006**: Reference prices MUST be captured when the derived quote is created, although other
  operator-created quotes capture none; they are never copied from the base quote.
- **FR-007**: Creating, editing or discarding an unshared derived quote MUST NOT change the base
  quote in any way. Only a share may close it (FR-051).
- **FR-008**: Derivation MUST be allowed from a quote in any status, shared or not, and any number of
  times from the same quote.
- **FR-009**: The base-document link MUST NOT be set, changed or removed by hand after creation, and
  MUST NOT point to a quote of another Organization; the server checks both at creation. Changing
  the buyer Organization (199 FR-009) MUST be refused, with a message to start a new quote, for a
  quote that has a base quote (on the create screen too) and for a quote that has derived quotes,
  whatever their status. Links made by *Submit again* count, earlier ones included (FR-024). Contact
  and payer changes stay possible. The refusal comes after the visibility check: for a quote the
  caller may not open, the answer is the one for a quote that does not exist.
- **FR-010**: Lines whose product the representative may no longer use MUST be left out of the
  prefill, and the screen MUST name them.

**Seeing the chain in the Admin UI (User Story 2)**

- **FR-011**: The admin screen of a derived quote MUST show its base quote by number and status as
  a link.
- **FR-012**: The admin screen of a base quote MUST list its derived quotes by number and status,
  each a link, newest first. Requests made by *Submit again* are in the list.
- **FR-013**: The base quote's history MUST show an entry "quote B created based on this quote",
  with actor, moment and B as a link; it may be computed on read. The derived quote's creation entry
  MUST name the base quote as a link. Both entries render in English and Polish like every history
  entry.
- **FR-014**: A quote the reader may not open MUST NOT be shown by number or link on any admin
  screen or history; the reader is told only that a related quote exists outside their reach.

**Seeing the chain in the customer's account (User Story 3)**

- **FR-020**: While a derived quote is unshared, nothing about it MUST be visible to any customer
  through any read of the base quote or any other quote: no link, number, count, status, history
  entry or notification (192 FR-003, FR-005, FR-012).
- **FR-021**: Once a derived quote is shared, the customer's detail of the derived quote MUST show
  its base quote by number as a link, and the first entry of the history the customer sees MUST name
  it, provided the customer user may open the base quote.
- **FR-022**: Once a derived quote is shared, the customer's detail of the base quote MUST show the
  derived quote by number and status as a link, and the base quote's history MUST show the entry of
  FR-013, dated at the share, provided the customer user may open the derived quote.
- **FR-023**: A quote the customer user may not open MUST NOT be identified to them by number, link or
  id, in any customer read, including the ids in history payloads. A *Superseded* base quote still
  shows its status.
- **FR-024**: The customer's *Submit again* MUST set the base-document link to its source and show
  the links of FR-011 – FR-013 and FR-021 – FR-022, at once, since the new request is never a draft.
  It MUST NOT close the source or ask about it. What it copies, how it prices and who may use it MUST
  NOT change. The new request MUST take the source's assigned operator while they are active, may
  handle quotes and reach the Organization, unless the Organization has representatives of its
  own who may and the operator is not one of them; otherwise it is unassigned. A module's routing hook still decides over it, and the
  operators are notified of the new request by its assignee as before. Requests resubmitted before this feature MUST get the link from
  their recorded source where that source still exists in the same Organization. When the new
  request would belong to another Organization than its source, it MUST be created as today, without
  a link (DR-12).
- **FR-025**: Only an administrator may use *New quote based on this one* (FR-001). The storefront
  offers no such action.

**Closing the base quote as superseded (User Story 5)**

- **FR-050**: A Quote Request MUST have a further status, *Superseded*: closed and final, shown under
  its own name (English and Polish) to the representative and the customer, on the quote, in both
  quote lists and on the PDF. It MUST be selectable wherever a quote list or a setting offers quote
  statuses. It is never counted as cancelled or expired, nor as open.
- **FR-051**: When a derived quote whose choice is *close the base quote* is shared and the base quote
  is open, the base quote MUST become *Superseded* in the same write as the share: both happen or
  neither does. This MUST NOT depend on the CRM. A base quote that is already closed MUST keep its
  status, and the share MUST proceed.
- **FR-052**: When the base quote is open, the create screen MUST offer the choice with *close*
  preselected. When it is closed, no choice is offered. The preselection MUST be decided in one
  place, so that changing it needs no other rework; there is no setting for it.
- **FR-053**: A representative who may edit the draft MUST be able to change the choice until the
  quote is shared; afterwards it is fixed. The share confirmation MUST name the base quote and say
  whether it will be closed, for *Share* and for *Create and share*.
- **FR-054**: On a *Superseded* quote the server MUST refuse accept, reject, customer edit, modify,
  share, approve, cancel, contact change, sending the PDF to the customer, and seeding a basket by the
  customer or by the representative. Order placement MUST refuse a
  basket that relies on its prices. Where the refusal is shown to a customer, it says the quote was
  replaced by a newer one. Reading, PDF download, assignment, *New quote based on this one* and
  *Submit again* stay available.
- **FR-055**: If the base quote was accepted after the representative was shown the share
  confirmation, a share that would close it MUST be refused with a message saying so and MUST change
  nothing. They may confirm again or keep the base quote open. Other changes to the base quote in the
  meantime do not stop the share; FR-051 applies to its status at that moment.
- **FR-056**: Closing MUST be mutually exclusive with every other transition of the base quote
  (accept, reject, revise, cancel, expiry); whichever commits second sees the first. A share MUST
  treat a base quote that an order already names as completed, even when its status does not say so
  yet: it is not superseded and the trigger of FR-030 does not fire.
- **FR-057**: *Superseded* MUST NOT be undone, by hand or by what later happens to the derived quote.
  The expiry sweep MUST leave it alone.
- **FR-058**: The base quote's history MUST record the closure with the actor, the moment and the
  derived quote, as one entry with FR-013's link for the customer. The closure MUST be audited as a
  change of the base quote. No notification is sent about it
  beyond the existing "quote prepared" one for the derived quote (Q11).
- **FR-059**: The closure MUST be announced to other modules after commit, naming both quotes and the
  Organization, whatever the CRM's state. It is not offered to outbound webhooks.

**CRM reaction in quote-led mode (User Story 4)**

- **FR-030**: The CRM's trigger mapping MUST offer a quote trigger *superseded by a derived quote*
  (209 FR-047), with an English and a Polish name.
- **FR-031**: The trigger MUST fire once for a quote, when it is closed as superseded (FR-051), and at
  no other time. 209's rules apply unchanged: only opportunities created in the mode (209
  FR-048), never a closed one (209 FR-043). A trigger that was missed, for example after a restart, MUST be applied later
  from the quote's status, as 209 does for its built-in triggers.
- **FR-032**: A derived quote MUST get its own opportunity through 209's creation path (209 FR-010)
  and MUST never be linked to the base quote's opportunity.
- **FR-033**: The first switch-on of quote-led mode MUST also map the trigger to *Superseded*. This
  amends the one sentence of 209 FR-049 that seeds *Superseded* unmapped; its other rules stand
  (nothing existing is changed). Where the mode was already switched on once, the
  trigger MUST stay unmapped until an administrator maps it; the documentation MUST say so.
- **FR-034**: With the CRM or quote-led mode off, no trigger fires and the quote side behaves
  identically. With the CRM on and quote-led mode off, a derived quote is a new quote like any other:
  it does not join the base quote's opportunity by itself, and the base quote's opportunity does not
  move. A *Superseded* quote does not count towards an opportunity's value unless an administrator
  selects that status among the statuses that count.

**Cross-cutting**

- **FR-040**: Every write (derivation, choice, closure) MUST run as an audited Command. The audit
  state records ids, numbers and codes only, never line content or prices
  (`specs/conventions/audit-state.md`); the base quote's id is an id and may be recorded.
- **FR-041**: The published admin and customer quote reads MUST expose the base quote, the derived
  quotes and the new status under the visibility rules of FR-014, FR-020 – FR-023. Because a new
  status value reaches every reader of quote statuses, each one in the repository MUST handle it,
  and the change is declared in the release notes. An earlier release MUST already have announced
  that the set of statuses may grow (Q-A); this feature MUST NOT ship before it.
- **FR-042**: The published create event of a derived quote MUST let other modules learn its base
  quote.
- **FR-043**: No new permission code. The action and the choice use `rfqs:handle`.
- **FR-044**: No new command-palette action: the action acts on the quote on screen, which the
  existing quote entries already reach (same reasoning as 207 FR-022).
- **FR-045**: Every new user-facing string (action label, base / derived labels, history entries,
  status, choice, share confirmation, out-of-reach notice, left-out-lines notice, refusal messages) MUST exist in English and Polish,
  admin and storefront.
- **FR-046**: With `quote_requests` off, nothing of this feature exists anywhere (action, links,
  entries, choice, API fields, trigger), per Principle XVII; stored links and statuses are kept. With `crm` or quote-led mode off, only User
  Story 4 is absent. Each surface's off-state test MUST cover the new surface.
- **FR-047**: The core MUST carry no deployment-specific wording or rule; the base quote's fate
  is platform behaviour.

### Key Entities

- **Quote Request** (existing): gains an optional base-document link to one other Quote Request of
  the same Organization, set at creation and immutable; a supersede choice, meaningful until it is
  shared; and the status *Superseded*, reached only from an open status. Its derived quotes are the Quote Requests
  whose link points to it.
- **Quote history entry** (existing): gains "created based on" (on the derived quote), "derived quote
  created" and "superseded" (on the base quote), each naming the other quote.
- **Quote trigger** (`specs/209-quote-led-crm/`): gains *superseded by a derived
  quote*.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A representative creates a quote based on an existing one, with all lines carried,
  in one action plus edits, without re-entering any line by hand.
- **SC-002**: From either quote of a derived pair, the other is reachable in one click on the admin
  screen and in the customer's account (once shared), in English and Polish.
- **SC-003**: In tests over every customer read, a derived quote that is unshared leaves zero
  observable trace on the base quote (no number, link, count, entry or notification).
- **SC-004**: In tests, a reader who may not open one quote of a pair never receives its number or
  link from any admin or customer read.
- **SC-005**: With quote-led mode on and the trigger mapped, every superseded quote whose opportunity
  was open ends in the mapped stage, and none is counted as lost (User Story 4).
- **SC-006**: With `crm` off or quote-led mode off, the acceptance tests of User Stories 1, 2, 3 and 5
  pass unchanged.
- **SC-007**: In concurrency tests of a share against accept, order, expiry and another share, no run
  ends with a derived quote shared and its base quote left open against the choice, or with an
  ordered base quote shown as *Superseded*.
- **SC-008**: After the share, no customer path (accept, basket, checkout) lets a superseded quote be
  ordered at its agreed prices.

## Late questions (answered 2026-12-16)

The owner chose option A for both; Q10 for now, so it may be revisited later.

- **Q10 — An accepted quote that is then superseded, in CRM figures.** In quote-led mode a customer's
  acceptance moves A's opportunity to *Won* by default, and 209 never moves a closed opportunity. If
  the accepted A is then superseded and B is accepted too, both count as won. (A) Leave it: 209 stays
  unchanged, and an administrator who counts only orders as won can remap *accepted* to an open
  stage. (B) Let this one trigger move a *Won* opportunity to *Superseded* while no order exists,
  which amends 209 FR-043 and FR-046. (C) For an accepted A, preselect *Keep A open*.
  **Answer: A, for now.**
- **Q11 — Telling the customer that the base quote was closed.** A cancelled or expired quote notifies
  its customer today. (A) No notification; the customer is told about the derived quote and sees the
  base quote's status. (B) Notify only a contact of the base quote who is not a recipient for the
  derived one. (C) Always notify about both. **Answer: A**: the case behind B is rare, and C
  sends two messages about one action.

## Out of Scope

- Revisions within one quote, and the history of a revision (already shipped).
- A customer-initiated change request ("ask for changes", *being changed* state, notification to the
  representative): a separate later feature (Q4).
- A view of the whole chain at once (a timeline across many quotes); each screen shows its direct
  base and direct derived quotes.
- Merging quotes or moving lines between existing quotes.
- Linking a quote to a base quote after creation, or unlinking one.
- Reopening a superseded quote, and a setting for the preselected choice.
- Order's *Clone to quote*: it sets no base-document link.
- New CRM reports; the CRM counts closed-not-lost as 209 FR-054 says.
- The base quote on the quote PDF, in notification e-mails (share, prepared) and as a column or
  filter of the admin quote list. The list gains only the new status.

## Assumptions

- The derived quote is created through the existing operator create path and screen, so drafts,
  share, validity default, party rules, minimums and the negotiation policy apply as for any
  operator-created quote.
- A quote never has more than one base quote.
- The base-document link is internal to one Organization; it never crosses tenants. This holds because
  neither linked quote may change its buyer Organization (FR-009), an Organization merge moves both, and
  a link is never made across Organizations (FR-024).
- Quote numbers are shown wherever a quote is named; the 8-character id is not used for the new
  links.
- **Superseding by default is expected to be confirmed by the business after this specification.** If
  it changes, only the preselected option changes (FR-052), with its tests and documentation; the rest
  of the feature supports both choices.
