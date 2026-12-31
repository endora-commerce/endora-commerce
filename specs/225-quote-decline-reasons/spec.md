# Feature Specification: Quote decline reasons and customer change requests

**Feature Branch**: `feat/225-quote-decline-reasons`
**Created**: 2026-12-28
**Status**: Draft, clarified 2026-12-28 (*Clarifications*). No question is open. DR-1 – DR-19 are
defaults the owner may veto.
**Input**: A business that sells through quotes wants to know why quotes are lost, and wants a customer
to be able to ask for a change instead of declining. The operator keeps a list of decline reasons
with names per language. A customer who declines a quote, and an operator who cancels one, picks a
reason. A customer can ask for a change with a comment; the quote then reads *being changed* until
the seller answers. Operators filter quotes by where they stand, see a report of declines by reason
counted from quotes, and the quote's sales opportunity moves by itself.

## Context

Measured on `origin/master` `339b63960e`. Module paths are relative to `packages/modules/`.

- **Decline (customer).** *Reject* closes the quote as *Canceled*, with an optional free text of up
  to 2000 characters. The API also accepts it for a request the seller has not answered and for an
  offer past its validity date, so it is also how a customer withdraws a request; the storefront
  shows the control only while an offer awaits the customer
  (`quote_requests/src/backend/services/rfq-service.ts`, `respondToRevision`;
  `storefront/components/rfq/RfqDetailActions.tsx`).
- **Cancel (operator).** Allowed on *Pending* and *Created from admin*, with the same optional text.
  Cancelling an unshared draft uses the same action and tells the customer nothing
  (`quote_requests/src/backend/commands/quote-request-admin-commands.ts`).
- **Declined quotes stay visible.** The customer's list and detail leave out only unshared quotes.
  A cancelled quote stays in both, with its reason, an operator's reason included.
- **No way to ask for a change.** A customer can edit their own request only until the seller has
  revised it, and the storefront offers no such edit. *Submit again* creates a new request.
  `specs/209-quote-led-crm/` and `specs/219-quote-base-document/` both left change requests, and 209
  the reason dictionary, to a later feature.
- **Where the free text goes today**: the quote itself (admin header, customer detail, admin and
  customer API), the quote's history, two customer e-mails (*offer rejected*, *quote cancelled*), the
  in-process event `rfq.canceled.v1`, the record other modules read, and the CRM's lost reason. The
  audit log records only whether a reason was given. Search, the PDF, the bell, push and the
  customer notification centre do not carry it. `rfq.canceled.v1` is not offered to outbound webhooks.
- **Quote-led CRM (209)** already moves the opportunity when a quote is rejected, cancelled,
  expires, is superseded and so on. Its *shared* trigger fires once per quote, so a later offer
  moves nothing.
- **Closing without a person choosing**: expiry and superseding set their own statuses, never
  *Canceled*. An Organization merge only re-points quotes. The only other way to cancel is the
  in-process command port other modules may call.

### Which phases already exist

No phase field is added: each phase is already readable from the status and the *shared* mark, except
in the two rows marked **gap**.

| Phase | Read today from | Admin list filter today |
| --- | --- | --- |
| Draft | *Created from admin*, not shared | Yes (sharing) |
| Shared, awaiting the customer | Open, shared, offer awaiting an answer | Partly (status and sharing) |
| Being changed | Nothing | **Gap** (User Story 2, FR-030, FR-041) |
| Accepted / ordered | *Approved* / *Completed* | Yes |
| Declined | *Canceled*; who closed it is only in the history | **Gap**: not separable from an operator's cancel (FR-041) |
| Expired | *Expired* | Yes |
| Superseded by a new quote | *Superseded* | Yes |

## Vocabulary

| Term | Meaning |
| --- | --- |
| **Decline** | The customer's rejection of a quote, or withdrawal of a request. |
| **Cancel** | An operator's closing of a quote the customer can see. |
| **Discard** | An operator's cancel of a draft that was never shared. |
| **Decline reason** | An entry of the operator's list, with a name per language and a permanent code. |
| **Comment** | The free text beside the reason: today's reason field. |
| **Change request** | The customer's request, with a comment, to change the offer they were sent. |
| **Being changed** | An open quote with a change request the seller has not answered yet. |

## Clarifications

### Session 2026-12-28

- OQ-1: What can the customer still open after declining a quote? → A: It moves to a *Closed* section of
  their quotes, together with cancelled, expired and superseded ones. Links to it and *Submit again*
  keep working. (Not chosen: hiding it completely; a setting.)
- OQ-2: Do customers and operators share one reason list, and does the customer see the reason an
  operator picked? → A: One shared list, and the customer sees the operator's reason. (Not chosen: a
  mark per reason saying who may pick it; showing the customer only the comment.)
- OQ-3: May the customer accept the offer after asking for a change? → A: No, not until the seller
  answers. Declining stays possible. (Not chosen: accepting ends the change request.)

## Derived rules (defaults the owner may veto)

- **DR-1 A reason is required exactly while the list has an active entry.** The list ships empty. So an
  upgrade changes nothing about declining, no separate setting is needed, and nobody faces a required choice with
  nothing to choose.
- **DR-2 The comment stays**, optional, beside the reason. Existing clients and records use it.
- **DR-3 *Being changed* is not a new status.** The published contract tells readers to treat an
  unknown status as closed, and this quote is open. It is a mark beside the status, as *shared* is.
- **DR-4 Discarding a draft** offers the reason but does not require it, and the report leaves it out:
  no customer declined anything.
- **DR-5 Another module's in-process cancel** may name a reason and is never refused for lacking one:
  nobody is there to choose, and the published method may gain only optional input.
- **DR-6 HTTP clients follow the same rule as the screens.** A client that sends no reason works until
  the operator adds the first one; then it is refused with a specific error.
- **DR-7 Names are live.** A quote points at its reason; a rename shows everywhere, old quotes
  included. Text already sent or copied elsewhere (e-mails, CRM lost reasons) keeps the old name.
- **DR-8 The seller answers a change request with what already exists**: a new revision (which may keep
  the terms and only add a note), an approval, a cancel, or sharing a quote based on this one.
  *Submit again* is the customer's own act and answers nothing.
- **DR-9 A change request notifies like a decline.** The owner ruled in
  `specs/179-rfq-and-customer-notifications/` (Q1, Q4, Q5) that every status change the buyer sees is
  e-mailed to the customer side and that operators are told of customer answers by the admin bell.
- **DR-10 Managing the list needs its own permission.** Whoever handles quotes does not thereby
  edit the company's reasons, as in projects.
- **DR-11 One reason per quote.** Several would make the report's shares add up to over 100%.
- **DR-12 *Closed* holds exactly *Canceled*, *Expired* and *Superseded*.** An ordered quote (*Completed*)
  and an accepted one stay in the current list as today, also when the accepted one's validity has
  passed. The section follows the status alone, so quotes closed before this feature move too.
- **DR-13 The two sections are a matter of the storefront.** The list opens on the current quotes. The
  customer API keeps returning every visible quote, so existing clients see no difference.
- **DR-14 A shared new quote that keeps this one open is an answer too.** The representative chose to
  leave both offers usable (219, User Story 5), so this one awaits the customer's answer again, on its
  old terms. Otherwise the customer could never accept it. This holds only if this quote is being
  changed: sharing never makes an unanswered request acceptable. And it holds only if whoever shares may
  see this quote; if not, it is left untouched and stays being changed until somebody with access
  answers it, in line with 219 and `specs/222-quote-request-visibility/`.
- **DR-15 An open change request stops no clock.** The validity date and automatic expiry run on, as
  they do for a customer request nobody has answered.
- **DR-16 One change request at a time, without edit or withdrawal.** The next one is possible after the
  seller's answer.
- **DR-17 Reasons are offered in the order they were added**, as in projects.
- **DR-18 An unknown closer stays unknown.** A very old, migrated *Canceled* quote may have no record of
  who closed it. It is neither *declined* nor *cancelled by an operator*; the report counts it under a
  label of its own, and no screen claims who closed it.
- **DR-19 The screen that manages the reasons is not released before the operator's cancel window asks
  for one.** Otherwise adding the first reason would make every cancel from the Admin UI fail.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Decline or cancel with a reason from the operator's list (Priority: P1)

An administrator keeps the list of decline reasons. A customer who declines a quote picks one and may
add a comment; so does an operator who cancels a quote. The quote shows the reason afterwards.

**Why this priority**: every other figure and filter depends on a reason being recorded.

**Independent Test**: add *Price too high* and *Delivery time*. Decline one quote as the customer with
*Price too high*; cancel another as an operator with *Delivery time*. Both admin screens show their
reason in the reader's language, and declining without a reason is refused.

**Acceptance Scenarios**:

1. **Given** the list has active reasons, **When** the customer opens the decline window, **Then** it
   offers the active reasons in list order, in the storefront's language, and an optional comment.
2. **Given** that window, **When** they confirm without a reason, **Then** the quote is unchanged and
   the window says a reason is needed. The same request sent to the API is refused.
3. **Given** a quote declined with *Price too high* and a comment, **When** an operator opens it,
   **Then** they see that the customer declined it, the reason and the comment, on the quote and in
   its history.
4. **Given** the list has active reasons, **When** an operator cancels a quote the customer can see,
   **Then** a reason from the same list is required in the same way, and the window says that the
   customer will see the reason and the comment.
5. **Given** an administrator adds, renames or archives a reason, **When** a customer next opens the
   decline window, **Then** it shows the current list.
6. **Given** a reason archived after it was used, **Then** quotes closed with it still show its name,
   and it is no longer offered.
7. **Given** an empty list, or one with only archived reasons, **Then** declining and cancelling work
   as before this feature, with an optional text only.
8. **Given** a quote closed before this feature with free text, **Then** that text reads as before
   on every surface.
9. **Given** an unshared draft, **When** an operator cancels it without a reason, **Then** it succeeds.
10. **Given** an operator cancelled a shared quote with a reason, **When** the customer opens it,
    **Then** they see that the seller closed it, the reason in their language and the comment.

---

### User Story 2 — The customer asks for a change (Priority: P1)

A customer who received an offer wants different terms. They choose *Ask for a change* and write what
should change. Their quote reads *Being changed*. The representative is told, reads the comment on the
quote, and answers with a new offer.

**Why this priority**: without it the only answers are yes, no or a phone call, and a decline is
recorded for a quote that is still alive.

**Independent Test**: share a quote, ask for a change with a comment as the customer. The customer sees
*Being changed*, the operator sees the comment and a bell entry. Save a revision; the customer sees an
offer awaiting their answer again. Works with an empty reason list and with the CRM off.

**Acceptance Scenarios**:

1. **Given** an offer awaiting the customer's answer, **When** they ask for a change with a comment,
   **Then** the quote reads *Being changed* in their list and on its page, and the quote stays open.
2. **Given** an empty comment, **Then** the request is refused and nothing changes.
3. **Given** a quote being changed, **When** an operator opens it, **Then** the state and the latest
   comment are shown before the quote's lines, with who asked and when, and the history has an entry.
4. **Given** a quote being changed, **When** an operator saves a revision, **Then** the state ends and
   the customer is asked for an answer as for any revision.
5. **Given** a quote being changed, **When** a quote based on it is shared and closes it, **Then** it
   is *Superseded* and no longer being changed. **Given** the representative chose to keep it open
   and may see it, **Then** it awaits the customer's answer again on its unchanged terms.
6. **Given** an operator was editing the quote when the change request arrived, **When** they save,
   **Then** the save is refused as an edit of an outdated quote, so they see the comment first.
7. **Given** a quote being changed, **When** the customer declines it, **Then** User Story 1 applies.
8. **Given** a request the seller has not answered, or a closed or accepted quote, **Then** *Ask for a
   change* is not offered and a direct request is refused.
9. **Given** a quote being changed, **Then** the customer is not offered *Accept*, the page says that the
   seller is preparing an answer, and a direct acceptance is refused with that explanation.
10. **Given** a quote being changed, **When** an operator cancels it, **Then** User Story 1 applies, the
    quote is closed and no longer being changed, and the change request stays in its history.
11. **Given** a quote being changed that the representative sharing a quote based on it may not see,
    **When** they share with the choice to keep it open, **Then** the share succeeds, the older quote is
    unchanged and still being changed, and the customer cannot accept it.
12. **Given** a request the seller has not answered, **When** a quote based on it is shared and keeps it
    open, **Then** the request still cannot be accepted.

---

### User Story 3 — A declined quote leaves the customer's current quotes (Priority: P2)

After declining, the customer no longer sees the quote among the quotes they are dealing with. It moves
to *Closed*, with the other quotes that ended without an order.

**Why this priority**: it is asked for explicitly, but the reason is recorded without it.

**Independent Test**: decline a quote; it is gone from the customer's current quotes and listed under
*Closed*, where it opens with its reason. The operator still sees it as before.

**Acceptance Scenarios**:

1. **Given** the customer declined a quote, **When** they open their list, **Then** the quote is not
   among the current quotes.
2. **Given** the same quote, **When** they, or a colleague who could open it before, open *Closed*,
   **Then** it is there with its status, and its page shows the reason and offers *Submit again* to
   whoever may use it today.
3. **Given** the same quote, **When** an operator who may see it opens the admin list, **Then** it is
   there as today.
4. **Given** quotes that are cancelled by an operator, expired or superseded, **Then** they are under
   *Closed*. **Given** accepted or ordered quotes, **Then** they are among the current ones.
5. **Given** an e-mail, a notification or a related quote that links to a closed quote, **When** the
   customer follows it, **Then** the quote opens.
6. **Given** a customer opens their quotes, **Then** the current ones are shown first and each section
   shows how many quotes it holds; an empty section says so.

---

### User Story 4 — Find quotes by where they stand and why they were lost (Priority: P2)

A sales manager filters the quote list by *being changed*, by who closed a quote and by decline reason.

**Why this priority**: it closes the two phase gaps; the data is useful on each quote without it.

**Independent Test**: with one quote being changed, one declined and one cancelled, each filter returns
exactly its quote, and a saved view brings the filter back.

**Acceptance Scenarios**:

1. **Given** a quote being changed, **Then** the list says so in its status, and a filter returns only
   such quotes.
2. **Given** cancelled quotes, **When** the manager filters by *declined by the customer*, **Then**
   quotes cancelled by an operator are left out, and the other way round.
3. **Given** a reason, archived or not, **When** the manager filters by it, **Then** only *Canceled*
   quotes with that reason are listed. **Given** a reason code that does not exist, **Then** the list is
   empty.
4. **Given** quotes declined before this feature, **Then** the *declined by the customer* filter
   includes them. **Given** a *Canceled* quote with no record of who closed it, **Then** neither the
   *declined* nor the *cancelled* filter includes it, and the *Canceled* status filter does.

---

### User Story 5 — Report of declines by reason (Priority: P2)

A sales manager sees, for a period, how many quotes were lost for each reason.

**Why this priority**: it is the business purpose of the list, and needs User Story 1's data first.

**Independent Test**: with the CRM off, decline three quotes with two reasons and cancel one; the
report's counts match, and each count opens the list with the same quotes.

**Acceptance Scenarios**:

1. **Given** a period, **Then** the report shows, per reason, the number of quotes declined by
   customers and the number cancelled by operators, separately, each with its share.
2. **Given** quotes canceled without a reason from the list, **Then** they are counted in a row *No
   reason given*. **Given** canceled quotes with no record of who closed them, **Then** they are counted
   under a label of their own. The total equals the quotes canceled in the period, discarded drafts
   aside; expired and superseded quotes are not counted.
3. **Given** a viewer who may not see every quote, **Then** only quotes they may see are counted.
4. **Given** a count of declines or cancels, **When** the manager opens it, **Then** the quote list shows
   those quotes. The count of quotes whose closer is unknown is not a link, nor is the total of the row
   *No reason given* while there are such quotes.

---

### User Story 6 — The sales opportunity follows (Priority: P3, quote-led mode)

With quote-led mode on, a declined quote's opportunity is lost with the chosen reason, and a change
request moves the card to the stage mapped to it, and back when the seller answers.

**Why this priority**: the quote side works without the CRM, and declines already move the card.

**Independent Test**: map the two new triggers to stages. Ask for a change, then save a revision; the
card moves to the first stage, then the second. Decline; the card is lost and names the reason.

**Acceptance Scenarios**:

1. **Given** *change requested* is mapped, **When** a customer asks for a change, **Then** the open
   opportunity moves to the mapped stage, its history naming the trigger and the quote.
2. **Given** *change answered* is mapped, **When** an operator saves a revision of a quote being
   changed, or shares a quote based on it that keeps it open, **Then** the opportunity moves to that
   stage.
3. **Given** a quote declined with a reason, **Then** the opportunity's lost reason names it, followed
   by the comment if there is one.
4. **Given** a trigger is not mapped, or the CRM or quote-led mode is off, **Then** nothing moves and
   the quote side is the same.

### Edge Cases

- **The chosen reason is archived while the window is open.** The decline or cancel is refused with a
  message, the current list is shown and the typed comment is kept.
- **The last active reason is archived.** From then on no reason is asked (DR-1), and the administrator
  is told so. Somebody who had picked it is refused once, and may then confirm without one.
- **The first reason is added while a decline window without reasons is open.** The decline is refused
  for lacking a reason, and the window then offers it.
- **A reason has no name in the reader's language.** Its default name is shown, to customers and in
  e-mails too.
- **The operator revises, cancels or replaces the quote, or it expires, while the customer declines or
  asks for a change.** One change wins; the other is refused, with nothing half written.
- **One person accepts while another asks for a change.** The first to be recorded wins. After an
  acceptance the change request is refused, as the quote is accepted; after a change request the
  acceptance is refused, although the offer's terms have not changed.
- **Two people of one Organization ask for a change at once.** One succeeds; the other is told that a
  change was already requested.
- **A change request on an offer past its validity date** is accepted: it commits nobody to a price.
- **The validity date passes while the quote is being changed.** The quote stays open and being changed.
  An answer that leaves the old date cannot be accepted, as today; the admin screen already warns of a
  passed date and offers to set a new one.
- **Nobody answers a change request.** Asking counts as activity, so automatic expiry, where it is on,
  counts from it and then expires the quote as it would an unanswered request, but never while the
  offer's validity date is still ahead. The customer can still decline before that.
- **An operator approves a quote being changed.** Allowed where approval is allowed today; it ends the
  state.
- **An order names a quote that was declined.** The order completes the quote as today; the quote is
  then *Completed*, leaves the report and returns to the customer's current quotes. Its reason stays in
  the history.
- **The seller declines to change anything.** They send a revision with a note and the same terms.
- **The customer asks for a change again after a new offer.** Allowed; every request stays in history.
- **An operator without permission to manage the list** can still pick from it.
- **An Organization merge** moves quotes with their reason and state and closes none.

## Requirements *(mandatory)*

### Functional Requirements

**The list of reasons**

- **FR-001**: An administrator with the permission of FR-044 MUST be able to add, rename, archive and
  restore decline reasons, and delete one that no quote uses.
- **FR-002**: A reason MUST have a default name and may have a name in each language of the platform;
  English and Polish MUST be editable on the same screen. Two reasons MUST NOT share a default name.
- **FR-003**: A reason's code MUST be derived when it is added and MUST never change.
- **FR-004**: The list MUST be the same for the whole platform and MUST ship empty.
- **FR-005**: Customers and operators MUST be offered the same active reasons, in the order they were
  added.
- **FR-006**: The screen that manages the list MUST say that customers read these names, and whether a
  reason is required now. Before the first reason becomes active it MUST say that customers, operators
  and API clients will have to give one; before the last is archived, that nobody will be asked.

**Declining and cancelling**

- **FR-010**: While the list has an active reason, a customer's decline and an
  operator's cancel of a quote the customer can see MUST be refused without one, on the screens and
  through the HTTP API alike, before anything is written. While it has none, neither asks.
- **FR-011**: A named reason MUST exist and be active at the moment of the write, whether or not one is
  required; otherwise the write MUST be refused with an error distinct from a missing reason.
- **FR-012**: An optional comment of up to 2000 characters MUST remain beside the reason, in the
  field API clients send today.
- **FR-013**: When and by whom a quote can be declined or cancelled MUST NOT change, including
  withdrawing an unanswered request and declining an offer past its validity date.
- **FR-014**: Cancelling an unshared draft MUST offer the reasons and MUST NOT require one.
- **FR-015**: A cancel by another module MUST be able to name a reason and MUST succeed without one.
- **FR-016**: Expiry, superseding and Organization merges MUST NOT ask for or record a reason.

**Where the reason is shown**

- **FR-020**: The admin quote screen and the admin history MUST show the reason, the comment and
  whether the customer or an operator closed the quote. When that is not recorded, they MUST say that
  the quote was canceled and MUST NOT say by whom.
- **FR-021**: The customer's page of a *Canceled* quote MUST show the reason, the comment and whether
  their own side or the seller closed it, whoever closed it. When that is not recorded, the page MUST
  say that the quote was canceled and MUST NOT say by whom. The operator's cancel window for a shared
  quote MUST say that the customer will see them.
- **FR-022**: The *offer rejected* and *quote cancelled* e-mails MUST give the reason in the
  recipient's language, followed by the comment, wherever they give the free text today, including
  in templates an operator has already edited.
- **FR-023**: The published quote reads, the record other modules read and the cancellation event MUST
  gain the reason's code. The existing free-text field MUST keep its meaning: the comment.
- **FR-024**: Quotes closed before this feature MUST show their free text unchanged on every surface.
  No reason MUST be guessed for them.
- **FR-025**: Reasons MUST be named from the live list, archived ones included.

**Asking for a change**

- **FR-030**: Whoever may accept or decline an offer that awaits an answer MUST be able to ask for a
  change to it, with a comment of 1 to 2000 characters. The quote then reads *Being changed* in the
  customer's list and detail and in the admin list and detail, and its status MUST NOT change.
- **FR-031**: It MUST be refused when no offer awaits an answer, when a change is already requested,
  and when the offer was revised since the customer read it.
- **FR-032**: The state MUST end when an operator saves a revision, approves or cancels the quote, when
  the customer declines, when the quote expires or is superseded, and when a quote an operator based on
  it is shared and keeps it open, by somebody who may see it. After a revision, and in the last case, the
  offer MUST await the customer's answer again. *Submit again* MUST NOT end the state. Such a share by
  somebody who may not see the quote MUST succeed and MUST leave the quote, its state and its history
  untouched. A share that keeps open a quote that is not being changed MUST NOT change whether that
  quote can be accepted.
- **FR-033**: While a quote is being changed, the customer MUST be able to decline it and MUST NOT be able
  to accept it. An acceptance MUST be refused with an error of its own, on the storefront and through the
  API, whoever created the quote and although its revision has not changed.
- **FR-034**: The admin quote screen MUST show the unanswered comment as plain text, its author and moment
  before the quote's lines. Every change request MUST stay in the history for both sides.
- **FR-035**: A change request MUST notify the same people through the same channels as a customer's
  decline: operators by the admin bell; the customer side by e-mail; and its members other than the
  one who asked by the notification centre and push. The e-mail MUST have its own editable template.
- **FR-036**: A change request MUST count as activity for automatic expiry and MUST NOT alter the
  offer's validity date. The passing of that date MUST NOT end the state or close the quote.
- **FR-037**: An operator's save that states the version of the quote it was based on MUST be refused when
  a change request arrived after that version. The Admin UI MUST always state it. In the API the version
  stays optional, as today: a save without one is accepted and counts as the seller's answer.

**The customer's closed quotes**

- **FR-038**: The storefront's quote list MUST have two sections: current quotes, shown first, and
  *Closed*, holding every *Canceled*, *Expired* and *Superseded* quote the customer may see, closed
  before or after this feature. Every other status MUST be among the current ones. Each section MUST
  show its number of quotes, have its own address and say when it is empty.
- **FR-039**: Who may open a closed quote, and *Submit again* on it, MUST NOT change. Every link to a
  closed quote MUST keep working.
- **FR-040**: The customer API's quote list MUST keep returning closed quotes, and the admin list MUST
  keep showing them.

**List, report and permissions**

- **FR-041**: The admin list MUST offer filters for *being changed*, for *declined by the customer* or
  *cancelled by an operator*, for the decline reason (*no reason given* included) and for the period in
  which a quote was closed (*Canceled*, *Expired* or *Superseded*), each combinable with the existing
  filters and kept in saved views. The *declined* and *cancelled* filters MUST cover quotes closed
  before this feature. Discarded drafts MUST NOT match *cancelled by an operator*; status and sharing
  find them, as today. A *Canceled* quote with no record of who closed it MUST match neither *declined*
  nor *cancelled*. The reason filter, *no reason given* included, MUST match only *Canceled* quotes; an
  unknown reason code MUST match nothing.
- **FR-042**: The report MUST count, for a chosen period, the quotes now *Canceled* by the moment they
  were closed: per reason, customers' declines and operators' cancels separately, with shares, and one
  row for quotes with no reason from the list. Quotes with no record of who closed them MUST be in the
  total under a label of their own. Discarded drafts MUST be left out. It MUST be computed from quotes
  and work without the CRM. A period is whole days in the platform's reporting time zone, in the report
  and in the list filter alike. Each count MUST open the list with the same quotes, limited to the
  status *Canceled*, except the count of quotes whose closer is unknown and, only while that
  count is above 0, the total of the row for quotes with no reason.
- **FR-043**: The filters and the report MUST apply the reader's Organization reach and the visibility
  setting of `specs/222-quote-request-visibility/`, so that no count reveals a quote they may not see.
- **FR-044**: Managing the list MUST need a new permission, shown on the roles screen. Reading the
  report and the reasons MUST need only the permission to read or handle quotes.
- **FR-045**: The list of reasons and the report MUST be reachable from the command palette.

**CRM**

- **FR-050**: In quote-led mode, the trigger mapping MUST offer two more triggers: *change requested*,
  and *change answered* (the state ended with the offer awaiting the customer again,
  FR-032). They follow the rules of `specs/209-quote-led-crm/` FR-042, FR-043 and FR-048, and a missed
  one MUST be applied later only if the quote is still in the state it announces.
- **FR-051**: The first switch-on of quote-led mode MUST also add an open stage *Being changed*, map
  *change requested* to it and *change answered* to *Shared*, with the transitions they need. Where the
  mode was already switched on, both MUST stay unmapped, and the documentation MUST say so. This adds to
  the default set of 209 FR-049; its other rules stand.
- **FR-052**: The lost reason of an opportunity closed by a decline or cancel MUST be the reason's name
  followed by the comment, or name the trigger when there is neither. The name is stored in the
  platform's default language, as 209 stores a trigger's sentence. This amends 209 FR-044, which knew
  only the text. Its rule on outbound events stands: the reason is empty for a customer's decline, and
  for an operator's cancel it is the text stored as the lost reason.

**Cross-cutting**

- **FR-060**: Every write MUST run as an audited Command. The audit entry of a quote MUST record the
  reason's code and whether a comment was given, never the comment or the reason's name.
- **FR-061**: An existing API client that sends no reason MUST work unchanged while the list is empty.
  The release notes MUST say that adding the first reason makes it required for API clients too, and that
  the storefront's quote list gains the *Closed* section on upgrade. Where
  this feature adds a value to a published closed set (history entry kinds, for example),
  `specs/conventions/contract-surface.md` applies: the set MUST have been announced as growing in an
  earlier release, or the plan MUST show that the rule does not cover it.
- **FR-062**: Every new user-facing string MUST exist in English and Polish, admin, storefront and
  e-mail.
- **FR-063**: With `quote_requests` off, nothing of this feature exists on any surface, and stored
  reasons and states are kept and return with it. With `crm` or quote-led mode off, only User Story 6
  is absent. With the admin bell off, a change request still succeeds.
- **FR-064**: A customer MUST be able to read the active reasons only while signed in, and
  MUST never reach a quote of another Organization through any action here.
- **FR-065**: For a decline, a cancel and a change request, a quote id that is unknown, of another
  Organization, not shared with the customer (customer actions only; an operator may discard an unshared
  draft, FR-014), or outside what the administrator may see (FR-043), MUST get the same not-found answer.
  It MUST come before any answer about a reason or a change request that depends on the quote or on the
  list. A malformed body may be refused first, because that answer depends on the body alone and is the
  same for every id.
- **FR-066**: The screen that manages the reasons MUST NOT be in a release whose Admin UI cancel window
  does not yet ask for a reason (DR-19).

### Key Entities

- **Decline reason** (new, platform-wide): permanent code, default name, name per language, order,
  archived or not.
- **Quote Request** (existing): gains at most one decline reason, who closed it as a value that can be
  filtered, and whether a change request is unanswered.
- **Quote history entry** (existing): gains *change requested* with its comment; the entries for a
  decline and a cancel gain the reason.
- **Quote trigger** (209): gains *change requested* and *change answered*.

## Success Criteria *(mandatory)*

- **SC-001**: While the list has an active reason, 100% of customer declines and operator cancels made
  by a person on a shared quote have one.
- **SC-002**: A customer declines with a reason, or asks for a change, in under 30 seconds.
- **SC-003**: For any period, the report's total, the quotes whose closer is unknown included, equals the
  number of shared *Canceled* quotes in the list for that period.
- **SC-004**: After an upgrade with an empty list, every existing API test of declining, cancelling and
  listing quotes passes unchanged.
- **SC-005**: Every free-text reason stored before the upgrade is readable where it was before.
- **SC-006**: In tests of a decline or change request against a concurrent revision, cancel, expiry,
  acceptance and replacement, no run leaves a closed or accepted quote marked as being changed, or an
  answer applied to an offer the customer did not see.

## Out of Scope

- A phase field on the quote, or statuses the operator can configure.
- Reasons for expired or superseded quotes, for accepting a quote, or for closing projects.
- Assigning reasons to quotes closed before this feature, or changing a reason after closing.
- Reopening a declined quote.
- Reasons only one side may pick, and ordering the list by hand.
- Editing or withdrawing a change request.
- Editing lines or proposing prices in a change request, attachments, or a conversation thread.
- A deadline or reminder for answering a change request.
- Amounts, trends and dashboards beyond the counts of FR-042; exporting the report.
- Archiving quotes after their validity ends, and ordering from an expired quote.
- A classification of quotes by kind; custom fields cover it.
- Offering the cancellation event to outbound webhooks.

### The comment and an anonymised customer account

Issue #3914 decided it after this spec was written: the anonymisation of an account also removes the
customer's own texts from quotes. `quote_request.erase_customer_texts` finds the texts of history entries
by their actor, so the change request's comment is removed with no further code **as long as** the
`change-requested` entry names the customer in `actor_customer_account_id` and keeps the comment in `note`.
Any other place that keeps the comment (a column of its own, a copy in another table) has to be added to that
Command, and `CUSTOMER_TEXT_ERASURE_RULES_VERSION` raised by one.

## Assumptions

- The projects module's loss reasons are the model for behaviour and screen. Its code is not
  imported: a module never uses another's internals, and quotes work with projects off.
- The reason names are the operator's content. The core ships no example reasons.
- Replacing a quote with one based on it works as in `specs/219-quote-base-document/`; this feature only
  ends the *being changed* state when it happens.
