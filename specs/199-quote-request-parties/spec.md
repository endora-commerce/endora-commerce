# Feature Specification: Quote request parties: payer, branch and contact, and the document currency

**Feature Branch**: `feat/199-quote-request-parties`
**Created**: 2026-12-02
**Status**: Draft — every decision of the originating specification is carried below as a platform
decision (*Clarifications*, carried decisions); platform clarify round 1 (2026-12-02) raised
PQ-1 – PQ-3, answered by the owner in round 2 (2026-12-02); round 3 found nothing further.
Product-owner acceptance on 2026-12-03: accepted with conditions (*Clarifications*, session
2026-12-03 acceptance); A-1 closed by the owner on 2026-12-03 (*Open Questions*)
**Input**: A B2B customer is often three parties at once: the Organization that **pays** and is
invoiced, the Organization that **buys** (a branch of a head office, or the head office itself),
and the **person** at the customer the operator deals with. A quote today names one Organization
and one customer account, and its currency is implicit in its lines. This feature gives a quote a
stored payer, branch and contact, and an explicit document currency decided by the sales channel,
and it closes the gap through which a basket made from a quote could be checked out in another
currency. It amends `specs/192-quote-request-draft-share/` FR-027 (*Amendment of 192* below).

This specification is the platform port of a deployment-level specification that its owner
clarified in full on 2026-12-01 and 2026-12-02. Its requirement numbers are kept one to one so
the deployment's tasks stay traceable (*Scope and requirement mapping*). Nothing here is specific
to one deployment: payer links are the platform's related-payers links, the head office is the
root of the Organization tree, and currencies come from sales-channel configuration.

## Context

Measured on `origin/master` `033367d36a` (2026-12-02). Module paths are relative to
`packages/modules/quote_requests/` unless they name another package.

- **A quote names one Organization and one customer account.** `organizationId` and
  `customerAccountId` are both required on the admin create
  (`packages/contracts/src/quote-requests.ts:860-863`, `adminCreateQuoteRequestSchema`); the
  admin edit (`adminPatchQuoteRequestSchema`, `:968`) takes notes, groups, lines and custom-field
  values only, so neither party can change on an existing quote. Nothing on a quote names a head
  office or a payer.
- **The PDF** prints the buyer Organization with its tax ID and address, the requesting customer
  and the assigned representative (`docs/quote_requests.md`, § *What the PDF prints*, `:1050`).
- **Organization tree.** Organizations nest, at most 10 levels; a roll-up-enabled user of a
  parent Organization and a scoped sales representative see the subtree; re-parenting is
  retroactive (`packages/modules/organizations/docs/organization-hierarchy.md:9`, `:27`, `:41`).
  A customer account carries `subtreeRollupEnabled`
  (`packages/contracts/src/customer-accounts.ts:161`).
- **Related payers** (`related_payers`, ships off): a buyer Organization's order may be paid and
  invoiced by another Organization through an active payer link; a link allows all of the payer's
  billing addresses or one of them; a personal (B2C) Organization can be neither side of a link;
  the module is switched on per sales channel (`related_payers.enabled`)
  (`packages/modules/related_payers/docs/related-payers/index.md:27`, `:69`). Quotes have no payer.
- **Addresses.** An Organization's address has a kind (`delivery` or `billing`) and a per-kind
  default flag (`packages/modules/addresses/docs/addresses.md:9`).
- **Share refusal (192 FR-027).** Sharing a draft is refused when the quote's customer account is
  absent or not a member of the quote's Organization (`not_member`), deleted or anonymised
  (`inactive`), or blocked (`blocked`)
  (`src/backend/services/operator-quote-sharing.ts:104-112`, called from
  `src/backend/commands/share-command.ts:97`).
- **Customer reads.** The customer list shows a non-administrator their own requests, an
  Organization *Administrator* the Organization's, and a roll-up login the subtree's; the detail
  goes through `findVisibleForCustomer` (`src/backend/services/rfq-service.ts:1371-1389`), which
  also guards accept, reject and convert.
- **Other ways a quote comes about.** A customer submits a request from the storefront; an
  operator uses an order's *Clone to quote*, which creates a customer-owned request; the
  cross-module `quoteRequestCommandPort.create` takes the admin create's input and runs the same
  Command (`packages/contracts/src/quote-requests.ts:1377-1391`; 192 FR-036).
- **Currency.** Every price on a request is in one currency, the default currency of the sales
  channel the request was raised on, fixed at creation; each line stores it
  (`docs/quote_requests.md:249`; `src/backend/services/line-currency.ts`). The quote has no
  currency of its own: it is read from its first line, or from its channel when it has none.
- **Conversion.** `convertToOrder` (`src/backend/services/rfq-service.ts:1205`) seeds the basket on
  the channel the customer converts on; the admin's *Prepare customer basket* uses the quote's
  own channel. An order takes its currency from the chosen delivery method
  (`packages/modules/orders/src/backend/services/order-service.ts:1690`) and does not compare it
  with the basket lines' currency, so a quote in one currency converted on a channel of another
  currency gives an order labelled in the second currency with amounts in the first.

## Scope and requirement mapping

In scope, all generic, all in the platform:

1. Payer, branch and contact on a quote; payer candidates and the preset (FR-001 – FR-003,
   FR-008).
2. A head-office contact as the quote's recipient (FR-004, FR-004b), which amends
   `specs/192-quote-request-draft-share/` FR-027.
3. Changing the parties (FR-009, FR-009a, FR-009b), the payer check at the share and at the first
   response (FR-011, FR-012), the empty payer, and display, lists and filters (FR-005 – FR-007,
   FR-010).
4. A stored document currency with its list column, filter and display (FR-020 – FR-023, FR-025).
5. Conversion on the quote's own channel and the order currency guard (FR-024).
6. A read of the payer links the candidate rule needs, owned by the related-payers module
   (FR-001, FR-014); and an additive read owned by the organizations module that lists an
   Organization tree from its root (`OrganizationDetailsPort.listTree`), so the branch search of FR-003 can reach branches a
   scoped operator sees under a head office they do not (PQ-3). No existing organizations read
   or route changes.
7. The one-time fill of quotes that exist at the upgrade (FR-013), with an upgrade note.
8. The platform storefront's quote pages show parties and currency (FR-007, FR-023).

**Requirement mapping.** Every requirement of the originating specification keeps its number:
FR-001 – FR-013, FR-004a, FR-004b, FR-009a, FR-009b and FR-020 – FR-025 here are those
requirements, worded generically. None is merged or split. FR-004a is kept as a reserved entry
(not built here) so that its number survives. Platform-only additions use numbers the originating
specification does not use:

| Here | Originating specification | Basis |
|---|---|---|
| FR-001 – FR-013, FR-004a, FR-004b, FR-009a, FR-009b | same numbers | owner decisions (carried) |
| FR-020 – FR-025 | same numbers | owner decisions (carried) |
| FR-014 | none | derived: Principle XVII applied to the payer links the candidates read |
| FR-015 | none | derived: the originating plan's handling of Organization merge and deletion (not an owner decision) |
| FR-016 | none | owner decision PQ-2 (round 2); the cross-module command port has no counterpart in the originating specification |

## Clarifications

### Carried decisions (owner, 2026-12-01 and 2026-12-02)

Decided by the owner on the originating specification and adopted here as platform decisions,
reworded without deployment facts. Their identifiers are kept for traceability.

**Round 1**

- Q1: Where does the quote's payer come from? → The operator picks it from the branch's
  candidates: the branch's linked payer (related payers), the head office (root of the tree), the
  branch itself. The preset is the linked payer if there is one, else the head office, else the
  branch itself (FR-001).
- Q2: Are payer, branch and contact stored, and what may change? → Stored on the quote when it is
  created; moving a branch in the tree or changing a payer link does not alter existing quotes. On
  a draft the contact, and the branch within the same payer, may change; after sharing only the
  contact; a different customer means a new quote (FR-008, FR-009).
- Q3: Who can be the contact? → A customer account of the branch or of the head office of that
  tree. A contact person without a login is a later feature with its own field (FR-004, FR-004a).
- Q4: How is the document currency chosen? → Through the sales channel, by configuration only;
  a basket and an order made from a quote must stay in the quote's currency when the customer is
  on a channel of another currency (FR-021, FR-024).
- Q5: May a draft's currency change? → No; another currency means a new quote (FR-025).
- Q6: Is a source file (for example the customer's inquiry) attached to the quote? → Not in this
  feature (*Out of Scope*).
- Q7: What does the customer see? → Payer, branch, contact and currency; never anything internal
  (FR-007).

**Round 2** (each answered with its recommended option)

- R2-1: Payer and contact on a quote the operator does not create (customer-submitted request,
  *Clone to quote*)? → Contact = the account that submitted the request, or the order's owner;
  payer by the default rule; the operator may change the payer among the current candidates until
  the first response is sent to the customer (FR-011).
- R2-2: The stored payer is no longer a candidate when the quote is shared; several payer links?
  → Sharing is refused with a message and, on the draft, the operator picks the payer again from
  the current candidates. With several active payer links there is no preset: the operator must
  pick (FR-001, FR-012).
- R2-3: Quotes created before this feature? → Filled once at the upgrade: payer by the default
  rule from the tree and payer links of that day; contact = the quote's customer account (FR-013).
- R2-4: A head-office contact and sharing? → The head-office contact is the platform recipient
  (e-mail, quote on their account) when their account is active and has roll-up visibility of the
  branch's quotes; otherwise sharing is refused with a message. This relaxes 192 FR-027 for this
  case only (FR-004b).
- R2-5: Which payer address is shown? → The payer's default billing address; when the payer link
  allows only one of the payer's billing addresses, that address (FR-006, FR-007).

**Round 3**

- R3-1: Is the payer checked at the first response to a customer-submitted request (or *Clone to
  quote*), and does the customer see the payer before it? → Checked at the first response like at
  sharing; the customer sees the payer only from the first response on (FR-007, FR-011, FR-012).
- R3-2: The payer when the branch has several active payer links and no operator picks at
  creation (customer-submitted request, *Clone to quote*, the one-time fill)? → The payer stays
  empty ("to be picked"). On a request the operator must pick before the first response. On a
  pre-existing quote it stays empty, the payer filter does not list it, and the operator may fill
  it once from the current candidates, also on a shared quote (a fill, not a change) (FR-001,
  FR-011, FR-013).
- R3-3: Changing the contact of a shared quote (or of a customer-submitted request)? → Allowed
  until the customer accepts or rejects and while the quote is not closed; the new contact must
  meet the sharing conditions and receives the "quote prepared" e-mail; the previous contact stops
  seeing the quote unless they see it as the Organization's administrator or through roll-up, and
  is not e-mailed (FR-009a; the roll-up exception does not hold, see the spike result of
  2026-12-02 below).
- Rules confirmed by the owner as decisions:
  - R3-R1: with several active payer links the create screen does not save until the operator
    picks a payer (FR-001);
  - R3-R2: sharing to a head-office contact is also refused when that account is no longer a
    member of the head office (FR-004b);
  - R3-R3: when the branch changes on a draft, the contact must stay valid for the new branch,
    otherwise the operator picks another contact before the change is saved (FR-009);
  - R3-R4: after sharing (and after the first response to a customer-submitted request) the payer
    is not checked again (FR-012);
  - R3-R5: the one-time fill covers drafts and shared quotes, is recorded in each quote's history
    and notifies nobody (FR-013);
  - R3-R6: names, tax IDs and addresses of payer and branch are shown as the registry holds them
    now; only which Organizations are payer and branch is stored (FR-006, FR-008);
  - R3-R7: a payer without a default billing address (and no single address fixed by its link)
    is shown without an address (FR-006);
  - R3-R8: payer, branch, contact and currency are admin list columns and filters (FR-005,
    FR-022);
  - R3-R9: the PDF prints the payer (name, tax ID, address), the branch (name, address) and the
    contact (name, e-mail) (FR-006);
  - R3-R10: the contact's e-mail is printed on the PDF (FR-006).

**Plan decisions and confirmed spec holes**

- P1: Where do payer candidates come from? → Only from a platform read of the related-payers
  links plus a pure candidate rule in the quote-requests module; no extension point for
  deployments now; one can be added later without changing stored data (FR-001).
- P2: Who owns the basket and order when a head-office contact accepts a branch quote? → The
  quote's branch, the head-office contact ordering on its behalf, provided the plan's feasibility
  spike shows it is possible; otherwise (fallback B) the head-office contact may only accept or
  reject and the branch's user or the operator turns the quote into a basket (FR-009b).
- P5: Where is the currency gap of FR-024 fixed? → In this public specification and its pull
  request; no private advisory (FR-024).
- P6: Placing an order from a quote in the Admin UI (at the agreed prices, on the quote's channel,
  linked to the quote)? → A separate follow-up platform specification; this feature delivers only
  the currency fix of FR-024 (*Out of Scope*).
- Hole 1: What is an active, valid payer link? → A link usable for an order on the quote's sales
  channel. Not a candidate: a link that is not active or is outside its validity, a payer that is
  blocked or a personal Organization, a link that allows no live billing address of the payer,
  and every link while related payers are switched off on the quote's channel (FR-001).
- Hole 2: Does a PDF of a customer-submitted request produced before the first response carry the
  payer? → No (FR-006, FR-007).
- Hole 3: What counts as "the customer accepted" for FR-009a? → The quote's status is Approved,
  including an operator's approve of a customer request (FR-009a).
- Hole 4: Is a resubmitted customer request a new quote for the payer rules? → Yes: the default
  rule is applied again and the previous payer is not carried over (FR-011).
- Hole 5: Does the customer's history show a contact change? → Yes, as "contact person changed",
  without names (FR-009a).

### Session 2026-12-02 (platform clarify, round 1)

The carried decisions answer every question about a two-level tree, an unscoped operator, and
the create screen and customer creation paths. Three questions fall outside what the originating
specification covered: trees deeper than two levels, the cross-module command port, and
sales representatives scoped to part of the Organization registry. They are open for the owner:

- PQ-1: In a tree deeper than two levels, are intermediate Organizations between the branch and
  the root payer candidates, and may their roll-up accounts be contacts? → open; marker in FR-001
  (affects FR-003, FR-004, FR-004b and the 192 amendment line).
- PQ-2: A quote created through the cross-module command port for a branch with several active
  payer links and no payer named: is the create refused, as on the create screen, or is the payer
  left empty to be picked before sharing? → open; marker in FR-016.
- PQ-3: A scoped sales representative handles a branch whose head office or linked payer is
  governed by another representative, so they cannot see that Organization elsewhere in the
  Admin UI. Is it still offered and shown as payer (name, tax ID, address), and is a head-office
  account still offered as contact? → open; marker in FR-005 (affects FR-001, FR-003, FR-004).

### Session 2026-12-02 (round 2)

Owner answers, each the recommended option:

- PQ-1 → **A**: the payer is only the tree's root, the branch itself or a linked payer; the
  contact is only an account of the branch or of the root. Intermediate Organizations are neither
  candidates nor contacts; extending this later does not change stored data (FR-001, FR-004).
- PQ-2 → **B**: a quote created through the cross-module command port for a branch with several
  active payer links and no payer named is created as a draft with an empty payer ("to be
  picked"); sharing is refused until the operator picks one. The port's create gains an optional
  payer (FR-001, FR-016).
- PQ-3 → **A**: the branch decides who sees a quote. A scoped sales representative sees the payer
  and a head-office contact (name, tax ID, address) as part of the quote and may pick them, but
  gains no access to those Organizations' own cards. The list and its filters show only quotes the
  representative already sees (FR-005).
  - Disclosure accepted by the owner with PQ-3 = A (2026-12-02, relayed by the coordinator at
    analyze): on a quote they handle, a scoped representative sees the payer's and the head
    office's name, tax ID and address, and the head-office contacts' name and e-mail (the e-mail
    the PDF prints anyway, R3-R10), also when another representative governs them. Review
    checkpoint A still reviews how it is bounded.

### Session 2026-12-02 (round 3)

Coverage pass over the spec as amended by round 2: every taxonomy category is Clear or left to
the plan (performance, observability, concurrency of party changes). No question asked.

### Session 2026-12-02 (spike, basket, P7)

- Spike result (the plan's feasibility spike, research R-05): P2 = A would need changes to order
  placement that this feature does not plan, because an order is always placed for the caller's
  Organization. → **Fallback B is built** (FR-009b): a head-office contact may accept or reject a
  branch quote, but converting it is refused; the branch's member converts it, or the operator
  after changing the contact to a branch member. The spike also found that a roll-up head-office
  login cannot open a branch quote's detail today unless it is the quote's contact, so FR-009a's
  roll-up exception for a previous contact does not hold.
- Owner, 2026-12-02 ("option 1"): the operator's *Prepare customer basket* when the quote's
  contact is a head-office account that is not a member of the branch? → Refused with its own
  operator message (the basket needs a branch user). The action is not widened, and the operator
  cannot name some other branch member for the basket (FR-009b).
- Owner, P7 = A, 2026-12-02: on an Approved quote whose current contact is a head-office account
  that is not a branch member, may the operator change the contact? → Yes, to an eligible member
  of the branch only. This is the one contact change allowed after the customer's decision, an
  exception to FR-009a: it is recorded in the history, the new contact alone receives "quote
  prepared", the quote stays Approved, and payer and branch stay frozen. A change to another
  head-office account is refused, and on an Approved quote whose contact is already a branch
  member every contact change is refused (FR-009a).
- Accepted builder decisions (generic, not owner decisions):
  - the version precondition on the party change is checked when the operator's request sends
    it, as on the quote's other admin writes, and is not required;
  - on a contact change the "quote prepared" notification goes to the new contact only, not to
    the Organization's other viewers (FR-009a).

### Session 2026-12-02 (coordinator decisions D1-D3 and checkpoint A fix round)

Decisions recorded by the coordinator on 2026-12-02. They are platform decisions, not owner
answers, and none widens the product beyond the requirement it is attached to.

- D1 (coordinator): a customer's conversion of a quote whose sales channel differs from the
  channel the customer is on seeds the basket on the quote's channel. The absolute `checkoutUrl`
  comes only from that channel's own validated `sales_channels.storefront_url` (https; see
  `contracts/admin-api.md` section 7). When the channel has no valid storefront address, the
  conversion is refused with `409 RFQ_CHANNEL_MISMATCH` and nothing is written. There is no
  environment-variable fallback (FR-024).
- D2 (coordinator): the P7 = A hand-over is extended from a head-office contact to any contact who
  is not a member of the branch: a head-office contact, one who has left the tree, or a deleted
  one. On an Approved quote the operator may change only the contact, and only to an eligible
  member of the branch (FR-009a, FR-009b).
- D3 (coordinator): when the sales channel has no name, the refusal token is `unnamed` and the
  message uses a sentence that leaves the name out (FR-024).
- Checkpoint A fix round (coordinator): head-office accounts are offered as contact only when
  eligible, plus the quote's current contact; a branch change re-checks the quote's assignee and
  is refused with `RFQ_ASSIGNEE_NOT_ELIGIBLE` when the assignee does not reach the new branch, so
  the operator reassigns first; personal (B2C) Organizations stay in the branch search, as a
  branch can be a personal Organization (FR-003, FR-004, FR-009).

### Session 2026-12-03 (owner terminology and checkpoint B outcomes)

- Owner, terminology, 2026-12-03: the UI calls the party the quote is for **Buyer** (pl
  "Nabywca"): on the admin quote card, the create screen, the PDF, the list headers ("Nabywca /
  Osoba kontaktowa") and the storefront. "Branch" (pl "oddział") stays in the UI only for tree
  wording: head office versus branch, the branch picker and branch-only lists. This specification
  keeps **branch** as the domain term in its requirements; wherever it says branch for the quote's
  Organization, the UI label is Buyer.
- Owner, 2026-12-03: customer-facing messages about the channel say "sales channel" (pl "kanał
  sprzedaży") (FR-024).
- Checkpoint B outcomes (2026-12-03, reviewers accepted):
  - the storefront's convert follows the validated, rebuilt absolute URL with a server-side
    redirect, not a client-side `window.location.assign` (FR-024);
  - the storefront hides "Place order" up front when the viewer's Organization is not the quote's
    Organization (P2 fallback B), and the server refusal of FR-009b remains the guard;
  - D-6 skip: the `head_office_contact` refusal token is read only by the customer, so the
    operator's surface is not changed for it;
  - the customer quote detail carries `salesChannelName` in the language of the request, else the
    channel's default language; a failed channel read gives `null` and the quote still reads
    (FR-024);
  - the channel option on the create screen carries the channel's `defaultCurrency` (FR-021);
  - FR-009a as built: the previous contact keeps the view only as the Organization's
    administrator.

### Session 2026-12-04 (owner manual test)

- The owner reviewed a full scenario walk (screenshots) on 2026-12-04 and asked for every finding
  to be fixed. No requirement changed; the findings are UI wording and presentation, except
  where noted. Fixed:
  1. Head-office accounts are marked in the contact selects ("— Konto centrali"). The groups
     read "Konta oddziału" / "Konta centrali", or "Konta nabywcy" for a root buyer.
  2. The parties dialog on a draft shows the current buyer. Focus goes to Cancel only when the
     buyer search leads the dialog.
  3. For a buyer the payer does not pay for, only the refusal is shown.
  4. The neutral note on the current contact shows first. Once the contact select is touched
     and left blank, it says a contact is required.
  5. The prepare-basket confirmation title matches its button.
  6. The storefront parties block is headed "Strony oferty" / "Quote parties".
  7. Storefront unit prices use the totals' money format ("88,00 zł").
  8. Storefront history actor labels are translated when rendered ("Administrator platformy",
     "Opiekun handlowy", "Klient"); stored data is unchanged.
  9. The list's currency filter is as wide as its neighbours.
  10. An empty buyer search shows a hint: a name (at least 2 characters) or a full tax ID. It
      does not list a first page of buyers, because of the search contract's two-character
      minimum and the cost of scoped reach.
  11. The admin create card is "Strony oferty", its dialog "Zmień strony oferty", its toast
      "Zaktualizowano strony oferty". Shared core keys are overridden locally; three unused core
      `rfqCreate.*` keys were removed.
  The create screen's contact and payer selects take the card's width.
- Owner, terminology, 2026-12-04: the parties block (storefront), the admin card and the dialog
  are called **Quote parties** (pl "Strony oferty"); the storefront calls the sales
  representative "opiekun handlowy". This supersedes the "Customer" / "Klient" heading noted
  under Session 2026-12-03.

### Session 2026-12-03 (product-owner acceptance)

Acceptance of FR-001 – FR-025 and of User Stories 1 and 2 on code commit `a8a251fc9f`, against the
tests (fork CI and the Postgres-backed run of the branch's contract and integration files, both
green on that commit), the two dev-stack walks and the checkpoint A and B reviews. The record,
with what was run, is in `tasks.md` § *Product-owner acceptance*. **Accepted with conditions.**

- Accepted: FR-001 – FR-005, FR-007 – FR-016 and FR-020 – FR-025. FR-004a is reserved and not
  built. FR-002 and FR-006 are accepted except for the one point of A-1.
- A-1 (open, for the owner): the PDF's buyer block prints the buyer Organization's registered
  address, as it did before this feature, while the quote card and the storefront print the
  buyer's billing address. When the payer is the buyer, the PDF prints that one block (FR-002),
  so the payer's address on the PDF is then the registered address, not the default billing
  address FR-006 requires. When they differ, the payer block prints the FR-006 address. Either
  FR-006 is amended (the buyer block keeps the registered address, also when the buyer pays) or
  the PDF is changed; not decided here.
  - Owner 2026-12-03: PDF prints the default billing address (FR-006 as written). The buyer
    block prints the buyer's default billing address, as the quote card and the storefront do,
    whether or not the buyer is the payer; the registered address is no longer printed.
- Scope notes, no requirement changed:
  - FR-007 is met on the opened quote. The customer's quote **list** shows the currency and no
    parties; the list is not in FR-007.
  - The owner's terminology (Buyer / "Nabywca") is applied to the party's label on every surface
    named. The create screen's section heading "Customer" / "Klient" over buyer, contact and
    payer was left as it was at first; since 2026-12-04 it is "Strony oferty" (see Session
    2026-12-04). The list's search placeholder is a shared core text and is left as it is.
  - FR-005: the list's payer and contact filters search only the Organizations and customers the
    operator reaches, so a scoped representative cannot filter by an out-of-scope payer shown in
    the column (PQ-3: no widened access).
  - FR-023: the storefront names the currency next to every price. Unit prices and totals use
    one money format since 2026-12-04 ("88,00 zł"); earlier unit prices read "10.00 EUR" beside
    totals "20,00 €".
- Evidence that is test-only (not walked on a stack), for the owner's manual test: an order
  placed from a quote basket (User Story 2 scenarios 5 and 8), a checkout completed on a second
  storefront origin, a scoped sales representative (scenario 30), the one-time fill on a real
  upgrade (scenarios 15 and 19), and Organization merge and deletion (scenario 28).

## User Scenarios & Testing *(mandatory)*

### User Story 1 — The operator makes a quote for a branch, paid by its head office, for a named person (Priority: P1) — MVP

An operator creates a quote for a branch of a customer whose head office pays. On the quote they
see who pays, which branch buys and who the person at the customer is; so do the PDF and the
customer.

**Why this priority**: Customers organised as a head office with branches, and companies paid for
by another Organization through a payer link, cannot tell from a quote which branch it is for and
who will pay.

**Independent Test**: In a tree with a head office and two branches, plus a company with a payer
link, create quotes with contacts; check the quote's screen, the quote list (columns, filters),
the PDF and the customer's view.

**Acceptance Scenarios**:

1. **Given** a head office with branches and no payer link, **When** the operator creates a quote
   and picks branch 1, **Then** the payer is preset to the head office, and the operator may
   instead pick branch 1 itself as the payer.
2. **Given** a company with no tree and no payer link, **When** the operator creates a quote for
   it, **Then** the company is the only candidate, it is both payer and branch, and the screen
   shows it once.
3. **Given** a company with one active payer link, **When** the operator creates a quote for it,
   **Then** the payer is preset to that linked payer, and the head office (if any) and the company
   itself are offered as alternatives.
   - (3a) **Given** a company with two active payer links, **When** the operator creates a quote
     for it, **Then** no payer is preset, both linked payers, the head office (if any) and the
     company itself are offered, and the quote cannot be saved until the operator picks one.
4. **Given** the create screen, **When** the operator picks the customer, **Then** they can find
   it by the head office's or the branch's name or tax ID and pick the head office itself or any
   branch of its tree.
5. **Given** branch 1 and its head office each with customer accounts, **When** the operator picks
   the contact, **Then** they choose among the active customer accounts of branch 1 and of the
   head office.
   - (5a) **Given** a draft for branch 1 whose contact is a head-office account that is active and
     sees the branches' quotes (roll-up), **When** the operator shares it, **Then** the head-office
     contact receives the e-mail and sees the quote on their account.
   - (5b) **Given** a draft for branch 1 whose contact is a head-office account without roll-up
     visibility, or an inactive or blocked one, **When** the operator shares it, **Then** sharing
     is refused with a message naming the reason, the quote stays a draft and nobody is told.
6. **Given** quotes for the head office and both branches, all with the head office as payer,
   **When** a manager filters the quote list by that payer, **Then** all three quotes are listed;
   filtering by branch 1 lists only branch 1's quote.
7. **Given** a quote with payer, branch and contact, **When** its PDF is previewed or downloaded,
   **Then** it prints the payer (name, tax ID and default billing address), the branch and the
   contact.
   - (7a) **Given** a quote whose payer is a linked payer whose link allows only one of the
     payer's billing addresses, **When** its PDF is produced or the customer opens it, **Then**
     that address is shown as the payer's address, not the payer's default billing address.
8. **Given** a shared quote, **When** the customer opens it on the platform, **Then** they see the
   payer (with the address of FR-006), the branch, the contact and the currency.
9. **Given** branch 1 is later moved to another head office, **When** someone opens a quote made
   before the move, **Then** it still shows the payer and branch stored when it was made.
10. **Given** a draft, **When** the operator changes its contact, or its branch to another
    Organization whose candidates include the stored payer, **Then** the change is saved and
    recorded in the quote's history; a branch outside that payer is refused with a message that a
    different customer needs a new quote.
11. **Given** a shared quote, **When** the operator changes its contact, **Then** the change is
    saved and recorded; payer and branch cannot be changed; the new contact must meet the sharing
    conditions and receives the "quote prepared" e-mail, and the previous contact no longer sees
    the quote unless they are the Organization's administrator; a roll-up login alone does not keep
    the view (FR-009a).
12. **Given** a draft whose stored payer link was revoked after creation, **When** the operator
    shares it, **Then** sharing is refused with a message that the payer is no longer a payer of
    this branch; the operator picks the payer again from the current candidates on the draft, and
    the change is recorded in the quote's history.
13. **Given** a customer of branch 1 (no payer link, head office above) submits a quote request
    from the storefront, **When** the operator opens it, **Then** the contact is that customer, the
    payer is the head office, and the operator may change the payer to branch 1 until they send
    the first response; after that the payer cannot change.
14. **Given** an operator uses *Clone to quote* on an order of branch 1, **When** the request is
    created, **Then** its contact is the order's owner and its payer follows the default rule, as
    in scenario 13.
15. **Given** quotes that existed before this feature, **When** the one-time fill runs, **Then**
    each gets a payer by the default rule from the tree and payer links of that day and the
    quote's customer account as contact, and the payer filter lists them like new quotes.
16. **Given** a customer-submitted request whose stored payer's link was revoked before the first
    response, **When** the operator sends the first response, **Then** sending is refused with a
    message that the payer is no longer a payer of this branch; the operator picks the payer again
    and sends.
17. **Given** a customer-submitted request before the first response, **When** the customer opens
    it, **Then** they see branch and contact but no payer; after the first response they see the
    payer.
18. **Given** a customer of a branch with two active payer links submits a quote request, **When**
    the operator opens it, **Then** the payer is empty ("to be picked"), and sending the first
    response is refused until the operator picks one of the candidates.
19. **Given** a pre-existing quote of a branch with two active payer links, **When** the one-time
    fill runs, **Then** its payer stays empty, the payer filter does not list it, and the operator
    may fill it once from the current candidates, also when the quote is shared; afterwards it
    cannot change.
20. **Given** a shared quote the customer has accepted or rejected, or that is cancelled, expired
    or completed, **When** the operator tries to change its contact, **Then** the change is refused
    with a message.
21. **Given** a shared quote, **When** the operator changes the contact to an inactive account, or
    to a head-office account without roll-up visibility, **Then** the change is refused with a
    message and the contact stays.
22. **Given** a shared branch quote whose contact is a head-office account with roll-up, **When**
    the contact accepts it, **Then** it is Approved; **When** the contact then tries to turn it
    into a basket, **Then** the conversion is refused with a message that a member of the branch
    converts it, and nothing is written (FR-009b, fallback B).
23. **Given** a customer-submitted request before the first response, **When** the operator sends
    its PDF to the customer, **Then** the PDF carries no payer (hole 2).
24. **Given** an operator approves a customer request, **When** the operator then tries to change
    its contact, **Then** the change is refused (hole 3).
25. **Given** a rejected (Canceled) customer request, **When** the customer resubmits it, **Then**
    the new request gets the payer from the default rule of that day, not the previous payer
    (hole 4).
26. **Given** a shared quote whose contact was changed, **When** the customer opens its history,
    **Then** it shows "contact person changed" without names (hole 5).
27. **Given** the related-payers module is not present, **When** the operator creates a quote for
    a branch that had a payer link, **Then** the candidates are the head office and the branch
    itself, and a draft whose stored payer is that formerly linked payer is refused at the share
    until the operator picks again (FR-014).
28. **Given** a quote whose payer is Organization A, **When** A is merged into Organization B,
    **Then** the quote names B as payer; **Given** a payer Organization deleted later, **When**
    the quote is opened, **Then** the payer is shown as deleted (FR-015).
29. **Given** a branch with two active payer links, **When** another module creates a quote for it
    through the cross-module command port without naming a payer, **Then** a draft is created with
    the payer "to be picked", and sharing it is refused until the operator picks one (FR-016).
30. **Given** a scoped sales representative who sees branch 1 but not its head office or its linked
    payer, **When** they create a quote for branch 1, **Then** the head office and the linked payer
    are offered and shown with name, tax ID and address and may be picked, a head-office account
    may be picked as contact, and the representative still cannot open those Organizations' cards
    (FR-005).
31. **Given** a tree head office → region → branch 1, **When** the operator creates a quote for
    branch 1, **Then** the region is neither a payer candidate nor a source of contacts (FR-001,
    FR-004).
32. **Given** an Approved branch quote whose contact is not a member of the branch (a head-office
    account, one who left the tree, or a deleted one), **When** the operator uses *Prepare customer basket*, **Then** it is refused
    with a message that the basket needs a branch user, and no basket is prepared (FR-009b).
33. **Given** an Approved branch quote whose contact is not a member of the branch (a head-office
    account, one who left the tree, or a deleted one), **When** the operator changes the contact to an eligible member of the branch,
    **Then** the change is saved and recorded, the new contact alone receives "quote prepared",
    the quote stays Approved, payer and branch are unchanged, and the new contact can turn it into
    a basket; **When** the operator instead changes it to another head-office account, or changes
    the contact of an Approved quote whose contact is already a branch member, **Then** the change
    is refused with a message (FR-009a, P7).

---

### User Story 2 — The quote is in the currency of the sales channel the operator picked (Priority: P1)

An operator makes a quote in EUR for a foreign customer on a channel whose default currency is
EUR; another makes one in PLN on a PLN channel. Every price on the quote, its totals, the PDF and
the customer's view are in that currency, and so are the basket and the order made from it.

**Why this priority**: A quote in the wrong currency cannot be sent, and an order whose amounts
and currency label disagree is a wrong order.

**Independent Test**: With two sales channels (default currencies PLN and EUR) and a customer
assigned to both, create one quote on each; check line prices, totals, the PDF, the customer view,
and the basket and order made from the accepted EUR quote.

**Acceptance Scenarios**:

1. **Given** a customer assigned to a PLN channel and an EUR channel, **When** the operator
   creates a quote on the EUR channel, **Then** the quote is in EUR: every line, total and the PDF
   show EUR, and the create screen shows the currency next to the channel choice.
2. **Given** a quote in EUR, **When** a line is added, **Then** its price is in EUR; one quote
   never mixes currencies.
3. **Given** quotes in PLN and EUR, **When** the quote list is opened, **Then** it shows each
   quote's currency and can be filtered by it, and amounts are never added up across currencies.
4. **Given** a draft in PLN, **When** the operator looks for a way to switch it to EUR, **Then**
   there is none; they create a new quote on the EUR channel.
5. **Given** an accepted quote in EUR raised on the EUR channel, and the customer is on the PLN
   channel, **When** the customer turns it into a basket, **Then** the basket is created on the
   EUR channel at the quote's prices and checked out there, and the order is in EUR with an EUR
   delivery method (FR-024).
6. **Given** a customer assigned only to the PLN channel, **When** the operator creates a quote,
   **Then** EUR is not offered.
7. **Given** an accepted EUR quote whose channel has no storefront, **When** the customer converts
   it from the PLN storefront, **Then** the conversion is refused with a message naming the EUR
   sales channel, and nothing is written (FR-024).
   - **Given** that EUR channel has no name, **Then** the message is the no-name sentence and
     still tells the customer to ask their sales representative (D3).
   - **Given** the EUR channel has a valid https storefront address, **Then** the customer is
     taken to checkout on that address; no other address is ever used (D1).
8. **Given** a basket made from an EUR quote, **When** an order is placed with a PLN delivery
   method, **Then** the order is refused and nothing is written (FR-024).

---

### Edge Cases

- **Head office as the buyer**: a quote for the head office itself has the head office as payer
  and branch (shown once), unless it has a linked payer.
- **Branch with its own tax ID** (a subsidiary under the head office): it is a branch of the tree;
  its candidates are its linked payer, the head office and itself.
- **Personal (B2C) Organization**: it cannot be part of a payer link, so its only candidate is
  itself; payer and branch are shown once (FR-002).
- **Several active payer links on one branch**: each linked payer is a candidate; nothing is
  preset and the operator must pick (R2-2). Where no operator picks (customer-submitted request,
  *Clone to quote*, the one-time fill) the payer stays empty until the operator picks it (R3-2).
- **Payer link inactive, revoked or outside its validity** when the quote is created: not a
  candidate (hole 1).
- **Candidates change after creation** (link revoked, inactive or expired, branch moved to another
  tree, related payers switched off on the channel): the stored payer stays (Q2). On a draft the
  share is then refused with a message and the operator picks the payer again (R2-2, FR-012); on
  a customer-submitted request or *Clone to quote* the same check runs at the first response
  (R3-1). After either, nothing is checked again (R3-R4).
- **Create and share** (192 FR-020): when the share part is refused for the payer (FR-012) or the
  recipient (FR-004b), the quote is saved as a draft and the refusal is shown, as for every share
  refusal.
- **Branch change on a draft and the contact**: the contact must remain valid for the new branch
  (FR-004); otherwise the operator picks another contact before the change is saved (R3-R3).
- **Branch change on a draft to an Organization not assigned to the quote's sales channel**:
  refused, since the currency comes from the channel and cannot change (FR-025).
- **Pre-existing quote with an empty payer** (R3-2): the Admin UI shows "payer not set"; the PDF
  and the customer view show no payer; the payer filter does not list it until it is filled.
- **Between the upgrade and the one-time fill** (derived from the originating plan): pre-existing
  quotes show "payer not set"; sharing a pre-existing draft asks the operator to pick a payer
  (FR-012). Nothing else is refused.
- **Pre-existing quote with no recorded sales channel** (derived from the originating plan; the
  channel is optional on the stored quote): its payer links are judged as on the default sales
  channel (FR-001, hole 1), its currency is the one its lines were stored in, and its conversion
  keeps today's behaviour, the channel the customer converts on (FR-024).
- **Contact change on a customer-submitted request before the first response**: allowed under
  FR-009a; the new contact receives the "quote prepared" e-mail (R3-3).
- **Head-office contact without roll-up, inactive, blocked or no longer a head-office member**:
  sharing is refused with a message (FR-004b); the quote stays a draft until the operator picks
  another contact or the account meets the condition.
- **Contact deactivated, blocked or removed before sharing**: sharing is refused (192 FR-027) and
  the operator picks another contact on the draft (FR-009).
- **Contact deactivated, removed or anonymised after sharing**: the quote still shows that person,
  marked as such (FR-010); the operator may pick another contact within FR-009a's limits.
- **Contact without a login account**: cannot be picked (FR-004a, *Out of Scope*).
- **Payer without a default billing address** (and no single address fixed by the link): shown
  without an address (R3-R7).
- **Pre-existing quotes and currency**: their currency is the one their lines were stored in.
- **Currency with no catalogue price**: lines stay unpriced on the draft and sharing is refused
  until they are priced (192 FR-026).
- **Organization merge or deletion** (derived, FR-015): a merge carries the payer from the merged
  Organization to the survivor, as it does the branch; a payer Organization deleted later stays
  named on the quote and is shown as deleted.

## Requirements *(mandatory)*

### Functional Requirements

**Payer, branch, contact**

- **FR-001**: A quote MUST hold three customer roles: **payer**, **branch** (the Organization that
  buys — the quote's Organization) and **contact**. When an operator creates a quote, they MUST
  pick the payer from the branch's candidates: each Organization the branch has an active, valid
  payer link to (a link usable for an order on the quote's sales channel; not usable: inactive,
  revoked or outside its validity; payer blocked or a personal Organization; no live billing
  address the link allows; related payers switched off on the channel) (hole 1); the root of the
  branch's tree when the branch is not the root; the branch itself. Organizations between the
  branch and the root are not candidates (PQ-1). The payer MAY be empty only in the cases of
  FR-011, FR-013 and FR-016 with several payer links (R3-2, PQ-2). The payer MUST be preset to the linked
  payer if there is exactly one, else the tree's root, else the branch itself (Q1). With several
  active, valid payer links nothing MUST be preset and the quote MUST NOT be saved until the
  operator picks a payer (R2-2, R3-R1).
- **FR-002**: When payer and branch are the same Organization, the Admin UI, the PDF and the
  customer view MUST show it once.
- **FR-003**: The create screen MUST let the operator find the customer by the name or tax ID of
  the head office or of any branch, and pick the head office or any branch of its tree as the
  branch. The search is available to every operator holding the quote-handling permission
  (`rfqs:handle`), the permission that gates creating a quote; it lists only branches the operator
  may see, also when matched by the name or tax ID of a head office they cannot see (PQ-3).
  Personal (B2C) Organizations stay in the search, as a branch may be one (checkpoint A).
- **FR-004**: The contact MUST be an active customer account of the branch or of the root (head
  office) of the branch's tree; accounts of Organizations between them are not contacts (Q3,
  PQ-1). The contact is the quote's
  platform recipient (its customer account). Head-office accounts are offered as contact only
  when they meet the sharing conditions of FR-004b, plus the quote's current contact, who stays
  listed (checkpoint A).
- **FR-004a**: *Reserved, not built here.* A contact person without a login account, in a field of
  its own next to the platform recipient of FR-004, is a later feature (Q3, *Out of Scope*). The
  number is kept for traceability.
- **FR-004b**: A head-office contact MUST be accepted as the platform recipient: when the quote is
  shared they receive the e-mail and see the quote on their account. Sharing MUST be refused with
  a message when that account is inactive or blocked, is no longer a member of the head office, or
  has no roll-up visibility of the branch's quotes; the quote stays a draft and nobody is told.
  This relaxes 192 FR-027 (the recipient must belong to the quote's Organization) for this case
  only; for a branch contact 192 FR-027 applies unchanged (R2-4, R3-R2; *Amendment of 192*).
- **FR-005**: Payer, branch and contact MUST be shown on the quote's screen, as columns of the
  admin quote list and as list filters; the payer filter lists every quote whose stored payer is
  the chosen Organization, whichever of its branches buys; a quote with an empty payer (R3-2) is
  shown as "payer not set" and is not listed by the payer filter (R3-R8). The list and its filters
  show only quotes the operator may see, as today: the branch decides it. A payer candidate or a
  head-office contact governed by another sales representative MUST still be offered, shown (name,
  tax ID and address of the Organization; name and e-mail of the contact) and pickable on a quote
  the operator handles; this MUST NOT give the operator
  access to that Organization's own card or any other surface (PQ-3).
- **FR-006**: The PDF MUST print the payer (name, tax ID, address), the branch (name, address) and
  the contact (name, e-mail) (R3-R9, R3-R10). The payer's address MUST be its default billing
  address; when the payer is a linked payer whose link allows only one of its billing addresses,
  that address (R2-5); with neither, no address (R3-R7). Names, tax IDs and addresses MUST be read
  from the registry at the time the PDF is produced (R3-R6). A PDF of a customer-submitted request
  or *Clone to quote* produced before the first response MUST NOT carry the payer, whoever it is
  sent to; an operator draft's PDF preview carries it (hole 2, R3-1).
- **FR-007**: The customer's view of a shared quote, and its PDF, MUST show the payer (with the
  address of FR-006), the branch, the contact and the currency (Q7, R2-5). On a customer-submitted
  request or *Clone to quote* the customer MUST see the payer only from the first response on;
  before it, the branch, the contact and the currency (R3-1). An empty payer (R3-2) MUST NOT be
  shown. This holds on the platform storefront's quote pages.
- **FR-008**: Payer, branch and contact MUST be stored on the quote when it is created; later
  changes of the tree, of payer links or of the Organizations' data MUST NOT change which payer
  and branch an existing quote names (Q2, R3-R6).
- **FR-009**: On a draft the operator MUST be able to change the contact, and the branch to
  another Organization whose candidates include the stored payer; after sharing only the contact
  MAY change (FR-009a). A branch change MUST keep a contact valid for the new branch (FR-004);
  otherwise the operator picks another contact before the change is saved (R3-R3). A branch change
  MUST also be refused with a message when the quote's assignee does not reach the new branch; the
  operator reassigns first (`RFQ_ASSIGNEE_NOT_ELIGIBLE`, checkpoint A). Changing the
  payer, or the branch to one outside the stored payer, MUST be refused with a message that a
  different customer needs a new quote, except: (a) on a draft whose stored payer is no longer
  among the branch's current candidates, the operator MUST be able to pick the payer again from
  the current candidates (R2-2); (b) on a quote of FR-011, the operator MUST be able to change the
  payer among the current candidates until the first response is sent to the customer (R2-1).
  Every change MUST be recorded in the quote's history (Q2).
- **FR-009a**: On a shared quote, and on a customer-submitted request or *Clone to quote*, the
  operator MUST be able to change the contact until the customer accepts or rejects the quote and
  while the quote is not cancelled, expired or completed; afterwards the change MUST be refused
  with a message. "Accepted" means the quote's status is Approved, including an operator's approve
  of a customer request (hole 3); a rejection closes the quote (Canceled). The new contact MUST
  meet the sharing conditions (192 FR-027 for a branch account, FR-004b for a head-office
  account); otherwise the change MUST be refused with a message. The new contact MUST receive the
  "quote prepared" e-mail with a link to the quote. The previous contact MUST stop seeing the quote
  on their account, except that they keep the view as the Organization's administrator; a roll-up
  login alone is not enough, and the previous contact MUST NOT be e-mailed. The feasibility spike
  found that a roll-up head-office login cannot open a branch quote it is not the contact of;
  whether roll-up logins may open branch quotes in general is not this feature's. The "quote prepared"
  notification of a contact change goes to the new contact only, not to the Organization's other
  viewers. The change MUST be recorded in the quote's history; the customer's history MUST show it
  as "contact person changed", without names (R3-3, hole 5).
  **Exception (P7 = A, extended by D2)**: on an Approved quote whose current contact is not a
  member of the branch (a head-office account, an account that has left the tree, or a deleted
  one), the operator MUST be able to change the contact to an
  eligible member of the branch; the change is recorded as above, the new contact alone receives
  "quote prepared", the quote stays Approved, and payer and branch stay unchanged. On an Approved
  quote, a change to another account that is not a branch member (another head-office account
  included), and any contact change when the contact is already a branch member, MUST be refused
  with a message. On an Approved quote the operator may change only the contact; no other change
  after the customer's decision is allowed.
- **FR-009b**: A contact who is not a member of the quote's branch (a head-office account; D2
  extends it to one who has left the tree and a deleted one for the operator's basket and the
  P7 hand-over) MAY accept or
  reject a branch quote, but turning it into a basket MUST be refused with a message saying that
  a member of the branch converts it (the plan's `head_office_contact` refusal). The branch's
  member converts it, or the operator after changing the contact to a branch member (FR-009a,
  P7). The operator's *Prepare customer basket* for such a quote MUST be refused with its own
  operator message saying the basket needs a branch user (the plan's `head_office_contact_basket`
  refusal), and nothing is prepared; the operator cannot name another branch member for the
  basket. The storefront MUST NOT offer "Place order" up front when the viewer's Organization is
  not the quote's Organization; the server refusal remains the guard (checkpoint B). This is P2 fallback B, built because the feasibility spike showed that P2 = A (basket
  and order owned by the branch for a head-office contact) needs order-placement changes this
  feature does not make (*Out of Scope*).
- **FR-010**: A contact who later becomes inactive, blocked, leaves the branch or is anonymised
  MUST still be shown on the quotes they are on, marked as such.
- **FR-011**: Quotes that do not come from the admin create screen (customer-submitted requests,
  an order's *Clone to quote*) MUST get: branch = the request's Organization; contact = the
  customer account that submitted the request, or the order's owner; payer = by the default rule
  of FR-001. A resubmitted customer request counts as a new quote: the default rule is applied
  again and the previous payer is not carried over (hole 4). The operator MAY change the payer
  among the branch's current candidates until the first response (revision) is sent to the
  customer; afterwards FR-009 applies as after sharing (R2-1). With several active payer links the
  payer MUST stay empty and the first response MUST be refused until the operator picks one
  (R3-2). When the first response is sent, the payer MUST be checked as in FR-012; if it is no
  longer a candidate, sending MUST be refused with a message and the operator picks again (R3-1).
- **FR-012**: When a quote is shared, its stored payer MUST be checked against the branch's
  current candidates (FR-001). If it is no longer a candidate, sharing MUST be refused with a
  message naming the reason (as 192 FR-027 refuses); the quote stays a draft, nobody is told, and
  the operator picks the payer again (FR-009 (a)) (R2-2). An empty payer on a pre-existing draft
  (FR-013) MUST be refused the same way until the operator fills it (derived from the originating
  plan; the owner decided the request case in R3-2). After sharing, or after
  the first response of FR-011, the payer MUST NOT be checked again (R3-R4).
- **FR-013**: Quotes created before this feature MUST get payer, branch and contact once, after
  the upgrade: branch = the quote's Organization; payer = by the default rule of FR-001, using the
  tree and payer links as of the day of the fill; contact = the quote's customer account. An
  operator MUST be able to run the fill once per installation and to preview what it would set
  before it writes; running it again MUST change nothing already filled. The fill MUST be recorded
  in each quote's history and MUST NOT notify anyone (R2-3, R3-R5). With several active payer
  links the payer MUST stay empty; the operator MAY fill it once from the branch's current
  candidates, also on a shared quote; that fill MUST be recorded in the quote's history and, being
  a fill and not a revision, MUST NOT notify the customer; once filled it follows FR-009 (R3-2).
  The release that ships this feature MUST carry an upgrade note naming the fill.
- **FR-014** *(platform-only, derived)*: When the related-payers module is not present (Principle
  XVII), a branch MUST have no linked-payer candidates: its candidates are the root and the branch
  itself, and a stored linked payer is then no longer a candidate for FR-009 (a), FR-011 and
  FR-012. The quote-requests module MUST keep working without it.
- **FR-015** *(platform-only, derived from the originating plan)*: An Organization merge MUST
  carry a quote's payer from the merged Organization to the surviving one, as it carries the
  branch; a payer Organization deleted later MUST stay named on the quote and be shown as deleted.
- **FR-016** *(platform-only)*: A quote created through the cross-module command port follows the
  admin create's rules for branch and contact (192 FR-036: it runs the same Command). The port's
  create MUST accept an optional payer, which MUST be a candidate; without one the preset applies.
  With several active payer links and no payer named, the create MUST NOT be refused: the draft is
  created with an empty payer ("to be picked"), and sharing it is refused until the operator picks
  one (FR-012) (PQ-2). The create screen keeps R3-R1.

**Document currency**

- **FR-020**: Every quote MUST have one document currency, decided when the quote is created; all
  its lines, totals and its PDF MUST be in that currency (no per-line currency).
- **FR-021**: The currency MUST come from the sales channel the operator picks on the create
  screen (its default currency), among the channels the branch is assigned to; the create screen
  MUST show the currency each channel implies, which each channel option carries as its
  `defaultCurrency`. Which channels and currencies exist is
  configuration (Q4).
- **FR-022**: The admin quote list MUST show each quote's currency and be filterable by it; no
  total MUST add amounts of different currencies (R3-R8).
- **FR-023**: The currency MUST be visible to the customer wherever prices are, including the
  platform storefront's quote pages.
- **FR-024**: A basket and an order made from a quote MUST keep the quote's currency and prices,
  including when the customer's current sales channel has another default currency: the basket
  MUST be created on the quote's sales channel and checked out there; when that channel has no
  storefront, the customer's conversion MUST be refused with a message naming the sales channel and
  nothing written. The absolute checkout address MUST be built only from that channel's own
  validated storefront address (https); otherwise the conversion is refused (`409
  RFQ_CHANNEL_MISMATCH`) and there is no fallback to a deployment-wide address (D1). The
  storefront follows that validated address with a server-side redirect. When the channel has no
  name, the message uses a sentence without the name (token `unnamed`, D3). The customer's quote
  detail carries the channel's name (`salesChannelName`) in the request's language, else the
  channel's default language, and `null` when the channel is unnamed or its read fails; an order whose delivery method's currency differs from the currency of a basket
  made from a quote MUST be refused and nothing written (Q4). Orders from baskets not made from a
  quote are unchanged. The fix is public, in this specification and its pull request, with no
  private advisory (P5). This feature does not add a way to place an order from a quote in the
  Admin UI (P6, *Out of Scope*).
- **FR-025**: The currency of a quote MUST NOT change after it is created; another currency means
  a new quote (Q5).

### Key Entities

- **Quote request**: gains stored payer, branch and contact roles (the payer may be empty only in
  the R3-2 and FR-016 cases, and is fixed from the share or the first response on); its document currency
  becomes an explicit, stored, visible property, still decided by the sales channel.
- **Payer**: the Organization that pays for and is invoiced for what the branch buys — a linked
  payer, the tree's root or the branch itself. Its address on the quote is its default billing
  address, or the one address its link allows (FR-006).
- **Branch**: the Organization that buys; the quote's Organization. This is the spec's domain
  term; the UI labels it **Buyer** (pl "Nabywca"), keeping "branch" only for tree wording
  (owner, 2026-12-03).
- **Contact**: a customer account of the branch or of the head office, and the quote's platform
  recipient (a head-office contact needs roll-up visibility, FR-004b).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For 100% of quotes made for a branch, the operator, a manager, the PDF and the
  customer can tell which branch buys and who pays without opening the Organization's card.
- **SC-002**: A manager lists all quotes paid by one payer, across its branches, with one filter.
- **SC-003**: 0 quotes mix currencies; an order made from a quote in currency X is in X (a basket
  made from it is never checked out in another currency).

## Assumptions

- "Operator" is any admin user holding the quote-handling permission (`rfqs:handle`), as in 192.
- The feature is always on; there is no setting. A deployment without trees or payer links sees
  payer = branch, shown once (FR-002).
- Who pays an **order** made from the quote, and what an invoice or an external system receives,
  is the order flow's; this feature stores and shows the payer on the quote only.
- Sales channels per currency, and which Organizations are assigned to them, are each
  installation's configuration; this feature adds no setting for them.

## Amendment of 192

`specs/192-quote-request-draft-share/` FR-027 ("Sharing MUST be refused … when the quote's
customer account is … no longer a member of the quote's Organization") is amended by FR-004b:
an active account of the root of the quote Organization's tree that holds subtree roll-up counts
as a member for that rule; a root account without roll-up is refused for that reason. A dated
line under FR-027 in 192's spec records it. 192's other statements of the same rule — the owner
decision "Sharing is refused when the customer account is inactive or no longer a member of the
quote's Organization" and User Story 2 scenario 5 — are governed by the same amendment and are not
edited.

## Out of Scope

- **Placing an order from a quote in the Admin UI** (an order from an accepted quote at the agreed
  prices, on the quote's sales channel, linked to the quote): a separate follow-up platform
  specification (P6). Until it ships, a quote whose channel has no storefront ends at acceptance.
- **A contact person without a login account**, its statuses and an invitation to the platform
  (FR-004a reserved).
- **A head-office contact ordering for a branch** (P2 = A: the basket and order made from a
  branch quote owned by the branch while a head-office account converts it): it needs order
  placement to accept a basket of an Organization other than the caller's. A possible follow-up
  specification that extends the orders module (FR-009b).
- **Links between a quote and CRM opportunities**, including copying payer, branch, contact and
  currency onto an opportunity.
- **A source file** (for example the customer's original inquiry) attached to the quote (Q6).
- **A quote phase or stage**.
- **The payer on the order, the invoice and in external systems** (order flow).
- **Exchange rates, currency conversion of prices, a per-line currency.**
- **A choice of payer address on the quote** (R2-5: the address follows from the registry and the
  link).
- **An extension point for deployments to supply payer candidates** (P1; can be added later
  without changing stored data).

## Open Questions

PQ-1 – PQ-3 were answered by the owner on 2026-12-02 (*Clarifications*, round 2).

- **A-1** (raised at acceptance, 2026-12-03; owner): which address does the PDF print for the
  buyer, and for a payer that is the buyer — the registered address, as built, or the default
  billing address of FR-006? (FR-002, FR-006; *Clarifications*, session 2026-12-03 acceptance.)
  **Closed.** Owner 2026-12-03: PDF prints the default billing address (FR-006 as written).
