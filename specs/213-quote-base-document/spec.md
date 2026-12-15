# Feature Specification: New quote based on an existing one, and the base-document chain

**Feature Branch**: `feat/213-quote-base-document`
**Created**: 2026-12-15
**Status**: Draft (specify). Clarification open: see the `[NEEDS CLARIFICATION]` markers and
*Open questions*. Not ready for planning.
**Input**: A business that does not rework quotes: every material change of terms is a **new**
Quote Request linked to the previous one through a *base document* reference, and both the sales
representative and the customer must be able to follow that chain. User story: as a sales
representative I want to create a new quote based on a previous one and see, in its history, a link
to the base quote, so that it is clear what was agreed before. Acceptance: given quote A, when the
representative picks *New quote based on this one*, quote B is created with A's lines and base
document = A; given quote B, when the customer or the representative opens its history, they see a
link to A. Open in the request: should the base quote close once a quote is derived from it?

## Context

Measured on `origin/master` `c1acdd624f` (2026-12-15). Module paths are relative to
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
  carries the source's id (`sourceRfqId`) and a `re-submitted` entry names both. **The source is
  not written**: nothing on it points forward. The admin history shows the source as the first 8
  characters of its id, as plain text, not a number and not a link
  (`quote_requests/src/admin/pages/RfqHistory.tsx`, `relatedRequest`); the storefront history shows
  a *re-submitted* entry with no reference to the other request.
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
- **Quote-led CRM is not on master.** `specs/209-quote-led-crm/` (open upstream) adds a CRM mode
  *one opportunity per quote*, quote triggers mapped to stages (209 FR-040 – FR-047), a stage kind
  *closed (not lost)* (FR-053 – FR-056) and a seeded, **unmapped** stage *Superseded* (FR-049).
  It explicitly leaves the trigger "superseded by a new quote derived from this one" and the
  *new quote based on this one* action to a later feature (209 D-8, FR-047, User Story 6): this
  one. 209 FR-010 gives every quote created in quote-led mode its own opportunity on every creation
  path, which includes an operator's create in the Admin UI; 209 FR-043 never moves a closed
  opportunity again.

## Vocabulary

| Term | Meaning |
| --- | --- |
| **Base quote** | The Quote Request a new one was derived from (A). |
| **Derived quote** | A Quote Request created by *New quote based on this one* (B). It is a new document with its own number, status, revisions and history. |
| **Base-document link** | The stored reference from a derived quote to its base quote. Set once, at creation; never edited by hand. |
| **Chain** | The quotes connected by base-document links, read in either direction: a quote's base quote and its derived quotes. |

## Clarifications

None yet. Open questions are listed under *Open questions* and marked in the text.

## User Scenarios & Testing *(mandatory)*

Stories 1 – 3 are the quote-side feature and do not depend on `specs/209-quote-led-crm/`. Story 4
depends on 209 being merged and on quote-led mode being on; it is a separate slice that can ship
later without reworking 1 – 3.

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
   content of the screen at save time; **and** A's status, lines, prices, validity and revision
   number are unchanged (unless *Open question Q1* decides otherwise).
3. **Given** that screen, **When** the representative leaves it without saving, **Then** nothing is
   created and nothing is recorded on A.
4. **Given** a representative who may not open A (outside their assignment scope or Organization
   reach), **Then** the action is not offered and a direct request to derive from A is refused as
   if A did not exist.
5. **Given** B was saved unshared, **Then** it behaves as any unshared quote: invisible to the
   customer, never expired automatically, shared with the existing *Share* action
   (192 FR-001 – FR-006, FR-020).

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
5. **Given** the customer's *Submit again* on a quote, **Then** it behaves as specified by
   FR-024 `[NEEDS CLARIFICATION: Q6]`.

---

### User Story 4 — The base quote's sales opportunity closes as superseded (Priority: P2, depends on `specs/209-quote-led-crm/`)

In quote-led mode every quote has its own opportunity. When a quote is superseded by a derived one,
the base quote's opportunity should leave the open pipeline as *Superseded*, neither won nor lost,
so that conversion is counted per quote and repeated renegotiation is visible. The derived quote gets
its own opportunity, as every new quote does in that mode.

**Why this priority**: Valuable for sales reporting, but it needs 209 on master, and the moment and
condition of the trigger depend on *Open question Q1*.

**Independent Test**: With 209 merged and quote-led mode on, map the new trigger to *Superseded*.
Derive B from A and perform the superseding event of FR-031. A's opportunity moves to *Superseded*
(closed, not lost), is not counted as lost in CRM analytics; B has its own new opportunity.

**Acceptance Scenarios**:

1. **Given** quote-led mode on, **When** B is derived from A and saved, **Then** B gets its own
   opportunity through 209's creation path (209 FR-010); A's opportunity is not linked to B.
2. **Given** quote-led mode on and the trigger *superseded by a derived quote* mapped to a stage,
   **When** the superseding event of FR-031 happens to A, **Then** A's opportunity moves to that
   stage as the system, with the trigger as the cause and B named in its history.
3. **Given** the trigger is unmapped, **Then** it moves nothing (209 FR-042).
4. **Given** A's opportunity is already closed (won, lost, closed), **Then** the trigger moves
   nothing (209 FR-043).
5. **Given** quote-led mode off, or the CRM module off, **Then** nothing in this story happens and
   User Stories 1 – 3 behave unchanged.

---

### Edge Cases

- **Base quote in any status.** Which statuses of A allow derivation, and whether A may have
  several derived quotes, is *Open question Q2*. Until answered, the spec assumes: every status,
  shared or not, and any number of derived quotes (a tree, not only a line).
- **Deriving from a derived quote.** Allowed: B may be the base of C. Each screen shows only its
  direct base and its direct derived quotes; the chain is walked link by link.
- **A line's product is no longer available** to the representative (deleted, or not visible to the
  admin's role). That line is left out of the new quote and the screen tells the representative
  which lines were left out. An archived product is handled as the create screen handles it today.
- **A's buyer Organization, contact or payer is no longer eligible.** The prefilled party is
  dropped and the representative picks another under 199's rules; sharing is refused as today
  (192 FR-027 for the customer account, 199 for the payer) while it is unresolved.
- **The representative changes B's buyer Organization** on the create screen or later on the
  unshared draft, which 199 FR-009 allows on any draft. A base-document link must never point to
  another Organization's quote. `[NEEDS CLARIFICATION: Q9]`
- **Organizations merged.** When A's and B's Organization is merged into another, the link follows
  both quotes (they move together under the existing merge reassignment).
- **B is cancelled or discarded.** The link stays and both screens keep showing it, with B's status.
- **Two representatives derive from A at the same time.** Two derived quotes exist; neither
  derivation is refused because of the other.
- **Negotiation lock.** B takes its own Organization's / account's current negotiation policy, not
  A's state at the time of A.

## Requirements *(mandatory)*

### Functional Requirements

**Deriving a quote (User Story 1)**

- **FR-001**: The admin Quote Request screen MUST offer *New quote based on this one* to an
  administrator who holds `rfqs:handle` and may open the quote. It MUST be refused server-side for
  anyone else, answered as if the base quote did not exist.
- **FR-002**: The action MUST open the existing quote create screen prefilled from the base quote,
  showing which quote is the base. Nothing is stored until the representative saves; leaving the
  screen creates nothing and records nothing on the base quote.
- **FR-003**: Saving MUST create a new Quote Request through the same create path as any
  operator-created quote (*Save* stores it unshared, *Create and share* shares it at once,
  192 FR-001, FR-020), with its own number and with its base-document link set to the base quote.
  The link and the creation are one write: either both exist or neither does.
- **FR-004**: The prefill MUST copy from the base quote the buyer Organization, contact, branch and
  payer (subject to 199's eligibility rules at the time of derivation), the currency, the sales
  channel, and every line with product, variant, packaging, quantity, the customer's line note, the
  representative's line description and position, plus separators.
  `[NEEDS CLARIFICATION: Q3 — which prices, groups, header note, custom-field values, assignee and
  Project link are copied]`
- **FR-005**: The derived quote MUST start with the store's default validity, counted from its own
  share (192 FR-030 – FR-032), never with the base quote's date.
- **FR-006**: Reference prices on the derived quote MUST be captured at its creation, as on any new
  quote; never copied from the base quote.
- **FR-007**: The base quote MUST NOT be written by the derivation except for the history entry of
  FR-013 `[NEEDS CLARIFICATION: Q1 — the base quote's own fate]`.
- **FR-008**: Which statuses of the base quote allow derivation, and whether one base may have
  several derived quotes. `[NEEDS CLARIFICATION: Q2]`
- **FR-009**: The base-document link MUST NOT be set, changed or removed by hand, by any actor, after
  creation, and MUST NOT point to a quote of another Organization. What happens when the buyer
  Organization of a derived draft is changed (199 FR-009) is `[NEEDS CLARIFICATION: Q9]`.
- **FR-010**: Lines whose product the representative may no longer use MUST be left out of the
  prefill, and the screen MUST name them.

**Seeing the chain in the Admin UI (User Story 2)**

- **FR-011**: The admin screen of a derived quote MUST show its base quote by number and status as
  a link.
- **FR-012**: The admin screen of a base quote MUST list its derived quotes by number and status,
  each a link, newest first.
- **FR-013**: The derivation MUST add a history entry to the base quote ("quote B created based on
  this quote", with actor, moment and B as a link) and the derived quote's creation entry MUST name
  the base quote as a link. Both entries render in English and Polish like every history entry.
- **FR-014**: A quote the reader may not open MUST NOT be shown by number or link on any admin
  screen or history; the reader is told only that a related quote exists outside their reach.

**Seeing the chain in the customer's account (User Story 3)**

- **FR-020**: While a derived quote is unshared, nothing about it MUST be visible to any customer
  through any read of the base quote or any other quote: no link, number, count, status, history
  entry or notification (192 FR-003, FR-005, FR-012).
- **FR-021**: Once a derived quote is shared, the customer's detail of the derived quote MUST show
  its base quote by number as a link, and its history MUST name the base quote, provided the
  customer user may open the base quote.
- **FR-022**: Once a derived quote is shared, the customer's detail of the base quote MUST show the
  derived quote by number and status as a link, and the base quote's history MUST show the entry of
  FR-013, from the moment of the share on, provided the customer user may open the derived quote.
- **FR-023**: A quote the customer user may not open MUST NOT be shown by number, link or existence.
- **FR-024**: The customer's existing *Submit again* (`resubmit`).
  `[NEEDS CLARIFICATION: Q6 — does it set the same base-document link and show the same links,
  or stay a separate relation as today]`
- **FR-025**: Who may derive. In this feature only an administrator (FR-001); a customer-initiated
  derivation is `[NEEDS CLARIFICATION: Q4]`.

**Superseded trigger — depends on `specs/209-quote-led-crm/` (User Story 4)**

- **FR-030**: When 209 is present, a quote trigger *superseded by a derived quote* MUST be
  registered through 209's extension point (209 FR-047); which module registers it is a plan
  decision. It appears in the
  trigger mapping and is applied like the built-in triggers.
- **FR-031**: The trigger MUST fire for the base quote's opportunity once per base quote, at the
  moment decided by Q1 `[NEEDS CLARIFICATION: Q1 / Q7 — on derivation, on the derived quote's
  share, or only when the base quote is closed as superseded]`. It moves only an opportunity created
  in quote-led mode (209 FR-048) and never a closed one (209 FR-043).
- **FR-032**: A derived quote MUST get its own opportunity through 209's existing creation path
  (209 FR-010); this feature adds no second mechanism and never links the derived quote to the base
  quote's opportunity.
- **FR-033**: Whether the new trigger is mapped to *Superseded* by default on installations where
  quote-led mode was already switched on (209 FR-049 seeds once). `[NEEDS CLARIFICATION: Q8]`
- **FR-034**: With 209 absent, the CRM off, or quote-led mode off, no trigger fires and
  FR-001 – FR-025 behave identically.

**Cross-cutting**

- **FR-040**: Every write (derivation, history entries) MUST run as an audited Command. The audit
  state records ids, numbers and codes only, never line content or prices
  (`specs/conventions/audit-state.md`); the base quote's id is an id and may be recorded.
- **FR-041**: The published admin and customer quote reads MUST expose the base quote and the
  derived quotes under the visibility rules of FR-014, FR-020 – FR-023. The change is additive.
- **FR-042**: The derivation MUST be announced to other modules after commit, so that User Story 4
  and later consumers need no change to this module's write path.
- **FR-043**: No new permission code. The action uses `rfqs:handle`.
- **FR-044**: No new command-palette action: the action acts on the quote on screen, which the
  existing quote entries already reach (same reasoning as 207 FR-022).
- **FR-045**: Every new user-facing string (action label, base / derived labels, history entries,
  out-of-reach notice, left-out-lines notice, refusal messages) MUST exist in English and Polish,
  admin and storefront.
- **FR-046**: With `quote_requests` off, nothing of this feature exists anywhere (action, links,
  entries, API fields, trigger), per Principle XVII. With `crm` or quote-led mode off, only User
  Story 4 is absent. Each surface's off-state test MUST cover the new surface.
- **FR-047**: The core MUST carry no deployment-specific wording or rule; the base quote's fate (Q1)
  is a platform behaviour or a store setting, never an overlay assumption.

### Key Entities

- **Quote Request** (existing): gains an optional base-document link to one other Quote Request of
  the same Organization, set at creation and immutable. Its derived quotes are the Quote Requests
  whose link points to it.
- **Quote history entry** (existing): gains two kinds, "created based on" (on the derived quote) and
  "derived quote created" (on the base quote), each naming the other quote.
- **Quote trigger** (`specs/209-quote-led-crm/`, not on master): gains *superseded by a derived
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
- **SC-005**: With quote-led mode on and the trigger mapped, 100% of superseded base quotes'
  opportunities end in the mapped stage and none is counted as lost (User Story 4).
- **SC-006**: With `crm` off or quote-led mode off, the quote-side acceptance tests (User Stories
  1 – 3) pass unchanged.

## Open questions

Each with options and the product owner's recommendation. Answers come from the owner.

- **Q1 — The base quote's fate when a quote is derived from it.** (A) It stays as it is, valid and
  orderable; only the links are added. (B) It is closed automatically as *superseded* (a new
  closing outcome, neither cancelled nor lost) when the derived quote is shared. (C) The
  representative decides at derivation (*keep the base quote open*, default, or *close it as
  superseded*), optionally with a store default. *Recommendation: C.* It serves both ways of
  working (both quotes stay orderable, or the old one is replaced), and it avoids two traps: under
  A, closing the old quote by hand means *Cancel*, which 209 counts as lost; under A with an
  automatic CRM trigger, the base quote's opportunity closes while the customer can still order the
  base quote, and 209 FR-043 would then never record that win.
- **Q2 — Which base quotes allow derivation, and how many derived quotes.** (A) Any status, shared or
  not, any number of derived quotes. (B) Only open quotes (`Created from admin`, `Pending`,
  `Approved`), any number. (C) Only a quote with no derived quote yet (a strict line).
  *Recommendation: A.* Renegotiating an expired or rejected offer is the common case.
- **Q3 — What the derived quote copies beyond FR-004.** Prices: (A) the base quote's agreed prices
  and discounts as a starting point, the customer's proposed prices not copied; (B) no prices,
  priced afresh like *Submit again*; (C) agreed and proposed prices. Groups: copy or not. Header
  note, custom-field values, assignee (base quote's or the deriving representative), Project link.
  *Recommendation: prices A; groups copied; header note copied; custom-field values copied;
  assignee = the deriving representative; Project link copied through the Projects module's link
  Command (207 FR-009).*
- **Q4 — Who may derive.** (A) Only an administrator, in the Admin UI. (B) Also the customer, as an
  *Ask for changes* action in their account that creates the derived quote. (C) The customer asks
  for changes (a comment marks the quote as *being changed* and notifies the representative), and
  the representative derives. *Recommendation: A in this feature; C as a separate later feature.*
- **Q5 — What the customer sees on the base quote once a derived quote is shared.** (A) A link to
  the derived quote and the history entry (FR-022). (B) Additionally a notice "replaced by a newer
  quote" near the actions, while the base quote stays actionable. (C) Nothing on the base quote;
  links only on the derived quote. *Recommendation: A; B only if Q1 keeps the base quote open.*
- **Q6 — The customer's existing *Submit again*.** (A) It sets the same base-document link, so a
  resubmitted request shows the same links both ways (replacing today's 8-character id). (B) It stays
  a separate relation, unchanged. *Recommendation: A*: one mechanism, no parallel chain.
- **Q7 — When the CRM trigger fires** (User Story 4). (A) When the derived quote is created.
  (B) When the derived quote is shared. (C) Only when the base quote is closed as superseded (if Q1
  = B or C). *Recommendation: follows Q1: C if Q1 = C; B if Q1 = B.* A draft that is later discarded
  must not have closed the base quote's opportunity, because 209 never reopens it.
- **Q8 — Default mapping of the new trigger.** (A) Mapped to *Superseded* on installations where
  quote-led mode has not been switched on yet, and left unmapped elsewhere for an administrator to
  map. (B) Mapped to an existing *Superseded* stage everywhere, once. (C) Never mapped by default.
  *Recommendation: A*: 209 FR-049 never changes an existing mapping.
- **Q9 — The buyer Organization of a derived draft is changed** (199 FR-009 allows it on any draft).
  (A) Refused while the quote has a base quote, with a message to start a new quote instead.
  (B) Allowed; the base-document link is dropped and the history records it. (C) Allowed only before
  the first save, on the create screen. *Recommendation: A*: simplest, and the link can never cross
  Organizations.

### Product-owner defaults (not owner answers; open to veto)

Written as firm requirements because the code base or a prior owner decision implies them; the owner
may overturn any of them at clarify.

- Validity starts fresh from the derived quote's own share (FR-005, from 192 FR-030 – FR-032).
- Parties are prefilled from the base quote under 199's rules (FR-004).
- History entries on both quotes, and the customer sees the base quote's entry only from the
  derived quote's share (FR-013, FR-020 – FR-022).
- Off-state: quote side works with the CRM or quote-led mode off (FR-034, FR-046).
- A reader who may not open the other quote sees only that a related quote exists (FR-014), and
  lines with an unusable product are left out and named (FR-010).
- The action opens the create screen; nothing is stored until save (FR-002).

## Out of Scope

- Revisions within one quote, and the history of a revision (already shipped).
- A customer-initiated change request ("ask for changes", *being changed* state, notification to the
  representative), unless Q4 answers B.
- A view of the whole chain at once (a timeline across many quotes); each screen shows its direct
  base and direct derived quotes.
- Merging quotes or moving lines between existing quotes.
- Linking a quote to a base quote after creation, or unlinking one.
- New CRM reports; the CRM counts closed-not-lost as 209 FR-054 says.
- The base quote on the quote PDF, in notification e-mails (share, prepared) and as a column or
  filter of the admin quote list. These surfaces are unchanged by this feature.

## Assumptions

- The derived quote is created through the existing operator create path and screen, so drafts,
  share, validity default, party rules, minimums and the negotiation policy apply as for any
  operator-created quote.
- A quote never has more than one base quote.
- The base-document link is internal to one Organization; it never crosses tenants.
- Quote numbers are shown wherever a quote is named; the 8-character id is not used for the new
  links.
- User Story 4 is planned only after `specs/209-quote-led-crm/` is on master; User Stories 1 – 3
  are plannable without it.
