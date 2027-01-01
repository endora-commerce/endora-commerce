# Feature Specification: Computed project value, Organization roles and close reasons

**Feature Branch**: `feat/223-project-value-and-parties`
**Created**: 2026-12-22
**Status**: Draft — clarified 2026-12-23 (§ *Clarifications*); two assumptions await the owner's
confirmation (§ *Assumptions*, FR-013 and FR-018)
**Input**: An operator that sells by projects needs four things from the Projects module: a project
value computed from its linked quotes and orders; the role each Organization plays in a project
(designer, installer, distributor and the like), shown on the project and on the Organization;
several reasons for closing a project, for won projects as well as lost ones, with a reminder to
complete the project's Organizations; and a custom field that opens a record in an external system.

**Amends** `specs/163-projects-and-tasks/spec.md` (that file is not edited):

| Statement of 163 | What changes |
| --- | --- |
| Assumption "Project value is entered by hand; it is not computed" | A value can be computed, and overridden by hand on one project (part A). |
| User Story 1 scenario 6, FR-005: closing as lost requires *a* loss reason | One or more reasons (FR-037). |
| User Story 1 scenario 5: closing as completed records the time only | Reasons can be recorded too, and are required once the operator keeps some (FR-038). |
| User Story 10 scenario 2: loss reasons with counts | A project counts once under each of its reasons (FR-042). |

It also amends `specs/192-organization-merge/spec.md`: the *value* a project merge lets the operator
choose is the manual value, and Organization roles and close reasons join its rules (*Edge Cases*).

## Vocabulary

| Term | Meaning |
| --- | --- |
| **Quote** | A Quote Request linked to a project. |
| **Manual value** | The amount and currency a person or an integration enters on a project. The only project value today. |
| **Computed value** | An amount derived from the project's linked orders or quotes. Never entered. |
| **Automatic values** | The module setting that puts the computed value in effect. Off by default. |
| **Override** | A person's explicit choice, on one project while automatic values are on, to put the manual value in effect there. A project without one is **automatic**. |
| **Value in effect** | The one of the two that the project shows, sorts by and is analysed by. |
| **Organization role** | What an Organization does in one project, from a list the operator keeps. **Not** a Project Role (what an *administrator* does in a project, 163) and not a permission. |
| **Close reason** | Why a project ended: a **win reason** for a completed one, a **loss reason** for a lost one. |

## What the platform does today *(measured on `master`, ddc85098a2)*

- A project's value is an amount with its currency, or nothing. It is typed in on *New project*. The
  API can change it later; the project's screen offers no way to.
- An order, a quote or an opportunity belongs to at most one project, and its Organization is one of
  the project's. Linking an order placed from a linked quote is a separate step done by hand.
- A quote's amount is one figure the Quote Requests module computes: net, over the lines, each at
  its agreed price or else the price the customer asked for. It can be absent (no line has a price)
  or marked *Partially agreed*.
- An order publishes its goods net (before any discount), its tax and its gross total. A discount is
  taken off the gross. The *Linked records* tab shows the gross total.
- Quote statuses are fixed: *Created from admin*, *Pending*, *Approved*, *Completed*, *Canceled*,
  *Expired*. Order statuses are the operator's own list; only a few, *Cancelled* among them, always exist.
- Order placement and status changes are announced to other modules, and so are a quote's
  modification by the operator, approval, cancellation and expiry. **Not announced**: a customer's
  own edit of a pending quote, and a quote becoming *Completed*.
- The Organizations of a project are chosen on *New project*. The API can change them later; the
  project's screen offers no way to.
- An opportunity in CRM already has a value that is either typed in or computed. Its rule adds
  orders and quotes together, orders at gross. This feature does not change it.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — The project is worth what its quotes and orders say (Priority: P1)

A project manager links quotes to a project while it is negotiated and orders once it is won.
Nobody retypes amounts: before the first order the project is worth its latest quote, and from the
first order on it is worth its orders together. The list, sorting and analytics use the same figure.

**Why this priority**: a value typed once and never corrected makes the list order and every money
figure of project analytics wrong.

**Independent Test**: with values computed, link three quotes to a project and read the latest one's
amount on the project; link two orders and read their sum; unlink both and read the quote again.

**Acceptance Scenarios**:

1. **Given** a project with three counting quotes and no order, **When** it is read, **Then** its
   value is the amount of the latest quote.
2. **Given** the same project, **When** two orders are linked, **Then** its value is the sum of the
   two orders' net amounts and no quote adds to it.
3. **Given** a linked quote with an opportunity of its own, also linked, **Then** the opportunity
   adds nothing.
4. **Given** a project with two counting orders, **When** one is unlinked or cancelled, **Then** the
   value is the other's amount.
5. **Given** a linked quote whose lines an operator changes, **When** the project is read, **Then**
   its value follows the quote's new amount.
6. **Given** the latest quote is only partially agreed, **Then** the value is that quote's amount
   and is marked *Partially agreed*, as the quote is on *Linked records*.
7. **Given** a newer quote none of whose lines has a price, **Then** it is passed over and the next
   one counts.
8. **Given** a project with nothing to compute from, **Then** it has no computed value: not `0.00`.
9. **Given** a project with a manual value, **When** the operator turns automatic values on, **Then**
   the project shows its computed value, or none if there is nothing to compute from; the manual value
   is kept unchanged and is back in effect when the setting is turned off.
10. **Given** a computed value, **When** a user opens *Linked records*, **Then** they can tell which
    records it was computed from and at which net amounts, so the figures shown add up to it.
11. **Given** a project whose newest quote is canceled and an older one is pending, **Then** the older
    one counts; **given** all its quotes are canceled or expired, **Then** the newest of them counts, so
    a lost project keeps its value.
12. **Given** a project whose only order is cancelled, **Then** its value is the latest quote's again.
13. **Given** two counting orders in PLN and a later one in EUR, **Then** the value is the sum of the two
    in PLN and the project names the third as left out for its currency.
14. **Given** a quote linked to an open or a closed project, **When** an order is placed from it, **Then**
    the order is linked to the project by itself, whatever the setting, the project's history says it
    came from the quote, and the computed value becomes the order's net amount.
15. **Given** an order with a discount, a paid delivery and tax, **Then** it counts at its goods' net
    amount before the discount, without the delivery and the tax.
16. **Given** the computed value changes because a quote was edited, **Then** the project's history gains
    no entry for the value; **given** somebody changes the manual value, **Then** it does, as today.

---

### User Story 2 — A person overrides the value of one project (Priority: P2)

With automatic values on, a project manager knows better in one case: part of the business was agreed
outside the platform. They enter the value by hand on that project. The others stay automatic.

**Why this priority**: computing is useful without it, but one wrong figure nobody can correct
discredits the rest.

**Independent Test**: with automatic values on, override one project, check it on its screen, in the
list and in analytics, link another order and see the value stay; return it to automatic.

**Acceptance Scenarios**:

1. **Given** automatic values are on, **When** a user who may edit the project overrides its value with
   an amount and a currency, **Then** that value is in effect on the project, in the list, in sorting
   and in analytics, and is marked as entered by hand on the project and in the list.
2. **Given** an overridden project, **When** its records change, **Then** its value stays, and its
   screen shows the current computed value beside it to a viewer who may read the source records.
3. **Given** an overridden project, **When** the user returns it to automatic, **Then** the computed
   value is in effect at once, and the amount entered is kept as the manual value.
4. **Given** an override is set, changed or ended, **Then** the project's history says who did it and
   when, with the manual value before and after, and never the computed amount.
5. **Given** an overridden project and a viewer who may not read quotes or orders, **Then** they see the
   manual value, as they see every manual value today, and that the computed one is unavailable to them.
6. **Given** automatic values are on, **When** *New project* is filled in, **Then** the project is
   automatic unless the user chooses to enter the value by hand.
7. **Given** an integration that writes `value` as today while automatic values are on, **Then** the
   write succeeds; on an automatic project the amount is kept and not put in effect, on an overridden
   one it becomes the value in effect.
8. **Given** a user who may view but not edit the project, **Then** they can neither override nor return.

---

### User Story 3 — The value never says what the viewer may not read (Priority: P1)

An administrator who may view projects but not quotes opens a project with one linked quote. The
quote shows as *Unavailable*, as today. A project value equal to its amount would undo that.

**Why this priority**: with a single linked record the value *is* that record's amount; 163 FR-023
withholds that amount from somebody who may not read records of its kind.

**Independent Test**: as an administrator with `projects:read` and without the permission to read
quotes, open a project whose value comes from a quote; check the project, the list, the list sorted
by value, analytics and the change history.

**Acceptance Scenarios**:

1. **Given** a value computed from quotes and a viewer who may not read quotes, **When** they see the
   project anywhere, **Then** the value is shown as unavailable to them, with neither the amount nor
   a kept manual value in its place.
2. **Given** the same viewer, **When** they sort the list by value, **Then** such projects come last,
   with those without a value, and their position tells nothing.
3. **Given** the same viewer, **When** they read analytics, **Then** no amount includes such a
   project, and the figure says how many projects it left out.
4. **Given** a value computed from orders and a viewer who may read orders but not quotes, **Then**
   they see the value.
5. **Given** a viewer who may not see the project, **Then** nothing of it is shown, as today.
6. **Given** a project valued by a linked quote, **When** an operator moves that quote to an Organization
   outside a viewer's reach, **Then** the viewer, who may read quotes in general, is given neither its
   amount nor its currency anywhere; the quote stops counting and the project is valued by what is left.
   Somebody who may see the quote reads on *Linked records* that it is left out and why.

---

### User Story 4 — Who does what in the project (Priority: P1)

The operator keeps a list of Organization roles: *Designer*, *Installer*, *Distributor*. On a
project, each Organization is given its role. On the Organization's screen, the *Projects* section
says in which role it takes part in each project.

**Why this priority**: an operator that sells by projects follows the designer who specified the
product and the installer who fits it, not only the buyer.

**Independent Test**: add the role *Designer*; on an existing project add an Organization as
*Designer*; open that Organization and find the project with *Designer* beside it.

**Acceptance Scenarios**:

1. **Given** an administrator who may configure projects, **When** they open the project
   configuration, from the sidebar or the command palette, **Then** they can add, rename in every admin
   language, archive, restore and delete Organization roles; the list starts empty.
2. **Given** a project, on creation or later, **When** a user who may edit it adds an Organization,
   **Then** they can give it a role or leave it without one.
3. **Given** an Organization on a project as *Designer*, **When** the *Projects* section of its screen
   is opened by somebody who may see the project, **Then** the project is listed with *Designer*.
4. **Given** a role used on a project, **When** it is archived, **Then** it stays on that project and
   is no longer offered; deleting it is refused.
5. **Given** an Organization with linked records on the project, **When** its role changes, **Then**
   the records stay linked; removing the Organization is still refused, as today.
6. **Given** an integration that sets a project's Organizations without naming roles, **When** it
   writes the set, **Then** every Organization that stays keeps its role.
7. **Given** a role is given, changed or taken away, **Then** the project's change history says so by
   the Organization's name and the role's name.
8. **Given** a representative who sees a project because they reach all its Organizations, **When** an
   Organization they do not reach is added, in whatever role, **Then** they no longer see the project,
   a member included, until it is removed; whoever adds it is told beforehand that this can happen.
9. **Given** the same representative, **When** they look for an Organization outside their reach to add,
   **Then** it is not offered, and a request naming it is refused.
10. **Given** an Organization is given a role, **Then** nobody's permissions change, and it cannot be
    given a second role in the same project.

---

### User Story 5 — Why projects are won and lost (Priority: P2)

Whoever closes a project picks one or more reasons, whether it was completed or lost.

**Why this priority**: a project is rarely lost for one reason, and reasons for winning are not
recorded at all today.

**Independent Test**: close one project as lost with two loss reasons and another as completed with
two win reasons; read both on their screens; reopen one and confirm its reasons are cleared.

**Acceptance Scenarios**:

1. **Given** an open project, **When** it is closed as lost, **Then** at least one active loss reason
   is required and several can be chosen.
2. **Given** the operator keeps win reasons, **When** a project is closed as completed, **Then** the
   active win reasons are offered, at least one is required and several can be chosen; a request that
   names none is refused and the project stays open.
3. **Given** the operator keeps no win reason, **When** a project is closed as completed, **Then**
   nothing is asked about reasons, and an integration completes projects as before.
4. **Given** a closed project, **When** it is read, **Then** all its reasons are named; reopening
   clears them and the history keeps what they were.
5. **Given** a project lost with *Price* and *No decision*, **When** analytics are read, **Then** it
   counts once under each reason and once in the number of lost projects.
6. **Given** projects closed before this feature, **Then** each lost one keeps its reason and each
   completed one has none.
7. **Given** an integration that closes a project as lost with the single reason it names today,
   **Then** the close succeeds as before.

---

### User Story 6 — Reminded to complete the Organizations at close (Priority: P2)

When a project is closed, the operator wants its Organizations and their roles to be complete,
because this is the last moment somebody has them in mind.

**Independent Test**: close a project for one Organization and see the reminder; close it anyway.

**Acceptance Scenarios**:

1. **Given** the operator keeps Organization roles, **When** a project is closed with either outcome,
   **Then** the closing window reminds whoever closes it to complete the project's Organizations and
   lists those it has with their roles, or says a role is missing.
2. **Given** the reminder, **When** the person closes the project anyway, **Then** it closes: the
   reminder never refuses.
3. **Given** the operator keeps no active Organization role, **Then** there is no reminder.
4. **Given** a project closed by an integration, **Then** nobody is reminded or notified.

---

### User Story 7 — Open the record in the external system (Priority: P3)

Some projects have a record in an external system. The operator adds a text custom field marked as a
web address; people paste the record's address and open it from the project with one click.

**Why this priority**: a text field already holds the address; only the click is missing.

**Independent Test**: define such a field, fill it on a project and follow the link.

**Acceptance Scenarios**:

1. **Given** the field is defined and filled, **When** the project is opened, by a reader or an
   editor, **Then** the value is a link that opens the record in a new tab.
2. **Given** a value that is not a whole `http` or `https` address, **When** it is saved, **Then** it is
   refused and the field is named.
3. **Given** a text field already in use, **When** the operator marks it as a web address, **Then** the
   values stored before are kept; one that is not an address is shown as plain text and is refused the
   next time that field is changed.
4. **Given** the mark is removed, **Then** the values are kept and shown as plain text.

---

### Edge Cases

- **A quote in a draft state.** A quote prepared by the operator and not yet shared with the customer
  counts like any other: customers see nothing of a project.
- **A rejected quote** is a *Canceled* one, whoever cancelled it. **A quote submitted again** is a new
  quote; until somebody links it, the project does not know it.
- **A quote becomes an order.** The order counts once it is linked, by itself or by hand. Until then
  the project keeps the quote's amount: a *Completed* quote counts.
- **An order placed from a linked quote cannot join** because its Organization is not one of the project's
  or it already is in a project: it is placed as usual, stays unlinked and nothing fails.
- **A second order from the same quote**, or an order that does not carry the quote's reference (FR-018),
  does not join by itself. Somebody links it by hand, and then it counts.
- **An order joins once, shortly after it is placed.** Unlinked by hand, it does not come back. Orders placed
  before the upgrade, before the quote was linked, or while Projects was off are linked by hand.
- **The two newest quotes were created at the same moment**, or the two earliest orders placed so: the one
  with the lower number counts as earlier. Numbers can carry a prefix, so they are compared the way a
  person reads them (9 before 10); if they still tie, the record's internal id decides, so the answer is
  always the same.
- **A linked quote's Organization and the project.** An Organization cannot leave a project while a record
  linked for it is there (FR-028), so a linked quote never loses its Organization that way. An operator can
  still move a quote not yet shared with the customer to another Organization. The link then stays, but the
  quote no longer counts, even if its new Organization is on the project too (FR-007a). It counts again if
  it is moved back, or unlinked and linked anew. An order placed from it joins only if the order's
  Organization is one of the project's.
- **A customer edits a pending quote.** The project's screen shows the new amount at once; the list and
  analytics follow when the project is opened or its value is next computed.
- **Goods are returned or an order is refunded.** The order's amount does not change, so neither does
  the project's value.
- **An order in a status of the operator's own** counts like any other that is not *Cancelled*.
- **Orders in several currencies.** The earliest placed counting order gives the currency; counting
  orders in another are left out and named. A quote brings its own currency, whatever the other quotes'.
- **An override in another currency than the computed value** is allowed. Each figure shows its own
  currency; they are neither converted nor compared.
- **An internal project** has no Organization, so nothing can be linked: it has no computed value.
- **Quote Requests is switched off.** A value computed from quotes shows as unavailable to everybody,
  as the quotes themselves do, and returns with them. A value computed from orders is unaffected.
- **Automatic values are turned off.** Every project shows its manual value, an overridden one the amount
  of its override. Overrides are remembered and hold again when the setting is turned back on.
- **The manual value of an overridden project is cleared.** An override needs an amount, so the project
  returns to automatic, also when it is cleared while automatic values are off.
- **An internal or empty project is overridden.** Allowed: the override needs no linked record.
- **A closed project is overridden**, or returned to automatic: allowed, as editing its value is today.
- **Projects is switched off and on again.** Values follow what happened meanwhile, without anybody
  opening each project.
- **A closed project** keeps following its records, like a closed opportunity in CRM: an order linked
  after completion counts.
- **Two projects are merged.** The linked records move, so the survivor's computed value is computed
  over both sets. The survivor stays automatic or overridden as it was. The preview offers the *manual*
  value only and says whether it is in effect; on an overridden survivor the chosen amount becomes the
  override, and choosing an empty one returns it to automatic. The archived duplicate shows no computed
  value. Close reasons, like the state they belong to, stay the survivor's.
- **Both merged projects name the same Organization.** The survivor's role wins, and a missing one is
  filled from the duplicate. An Organization only the duplicate has joins with its role.
- **Two Organizations are merged.** The surviving Organization keeps its own role on a project both
  take part in, or takes the duplicate's if it had none; on the others it takes the duplicate's.
- **The last active win reason is archived.** Completing stops asking.
- **An Organization role is renamed.** Every project shows the new name; past history entries keep
  the name they were recorded under.
- **A close reason is renamed.** Past history entries show its present name, as loss reasons do today:
  history names a close reason from the live list.
- **A customer** sees nothing of this on the storefront.

## Requirements *(mandatory)*

### Functional Requirements

**A. Computed value**

- **FR-001**: System MUST compute a project's value from its linked records as follows: with at least
  one counting order, the sum of the counting orders' net amounts; otherwise, the amount of the
  latest quote; otherwise, none. Orders and quotes are never added together.
- **FR-002**: Opportunities MUST NOT count in any case.
- **FR-003**: One module setting, *automatic values*, off by default, MUST decide whether computed
  values are used. Off: every project's manual value is in effect. On: every project's computed value
  is, except on a project with an override. Its description MUST say what happens to values already
  entered.
- **FR-004**: No computation, and no change of the setting, may change, clear or turn into an override a
  manual value.
- **FR-005**: The latest quote is the most recently created one that is neither *Canceled* nor
  *Expired*; if there is none, the most recently created one whatever its status.
- **FR-006**: A quote without an amount (no line has a price) MUST be passed over as if it were not
  linked. A quote's amount MUST be the one the Quote Requests module publishes; Projects MUST NOT
  compute its own. A value from a quote whose lines are not all agreed MUST carry the marker the quote
  does.
- **FR-007**: Every linked order counts except a *Cancelled* one. With only cancelled orders the
  project is valued by its quotes. Returns and refunds do not change the amount an order counts at.
- **FR-007a**: A linked record whose Organization is no longer the one it was linked for MUST NOT count, as if
  it were not linked, in FR-005 and FR-007 alike. The link stays. The value MUST be recalculated after
  such a move, within the time of FR-011. Merging two Organizations is not such a move: the link follows and
  the record keeps counting. While the merge runs, a viewer whose reach is limited to some Organizations may
  briefly see the value as unavailable (FR-014).
- **FR-008**: An order counts at the net amount of its goods, before an order discount and without
  delivery, payment surcharge or tax.
- **FR-009**: A computed value has exactly one currency: the latest quote's, or that of the earliest
  placed counting order. Counting orders in another currency MUST be left out and named on the project
  to a viewer who may read them. No amount is converted.
- **FR-010**: The value in effect MUST be the one shown on the project, in the list and in the
  project's data for other modules and API clients, sorted by, and used by every money figure of
  analytics. While automatic values are on, the project MUST say whether its value was entered by hand
  or computed, and if computed, from orders or from a quote.
- **FR-011**: The value on the project's screen MUST be current when the project is opened. The list, sorting
  and analytics MUST follow a link, an unlink, a status change of a linked record and an operator's change
  of a quote, its Organization included, shortly after: within one minute. The project's screen MUST NOT
  fall back to a stored figure that comes from records the viewer could not see; the value is then
  unavailable to them (FR-014).
- **FR-012**: A change that no module announces (today, a customer's own edit of a pending quote) MUST
  reach the list, sorting and analytics at the latest when the project is next opened or its value is
  next computed, as for a computed opportunity.
- **FR-013**: After the operator turns automatic values on, and after Projects or Quote Requests is
  switched on again, every affected project MUST be brought up to date without being opened. After
  Projects was off, the list, sorting and analytics may lag by up to an hour; the project's own screen is
  current when opened (*Assumptions*).
- **FR-014**: A viewer MUST be given a computed value only if they may read records of the kind it was
  computed from (orders or quotes) and can reach the records it comes from. Otherwise it is unavailable
  to them, distinguishable from "no value", and MUST NOT be inferable from sorting, analytics, history,
  or the data given to another module on their behalf. While it is unavailable, no surface (project,
  list, sorting, analytics, module interface) may show its amount or its currency. A viewer whose reach
  is limited to some Organizations also sees the value as unavailable in the list, sorting and
  analytics, and gets it so through the module interface, while the project awaits recalculation; the
  project's own screen stays correct (FR-011). This follows 163 FR-023. A manual value in effect is
  shown to everybody who may see the project, as today.
- **FR-015**: A money figure of analytics MUST say how many projects it left out because their value is
  not available to the viewer, apart from those without a value.
- **FR-016**: A change of the computed value is not an entry in the project's history: the link, the
  unlink or the record's own change is. A change of the manual value stays in history as today.
- **FR-017**: While automatic values are on, *Linked records* MUST show, for each record the computed
  value comes from, that it counts and the net amount it counts at, to a viewer who may read that record.
  A record left out because its Organization changed (FR-007a) MUST be shown there as left out, with the
  reason, to a viewer who may see that record; to anybody else it is unavailable, as today.
- **FR-018**: An order placed from a quote linked to a project MUST be linked to that project by itself,
  once, after it is placed, if its Organization is one of the project's and it is in no other project.
  This holds whatever the setting and the project's state. The project's history MUST record the link
  and that it came from the quote. It MUST NOT delay or fail the order. The link follows shortly after
  placement, normally within about 20 seconds; an attempt that fails is repeated for 7 days. If every
  attempt fails, that is logged and the order is linked by hand; so is one the platform could not note
  for joining because it stopped at the moment of placement. An order unlinked by hand MUST NOT join
  again by itself. *An order placed from a quote* is one that carries the quote's reference: the
  customer converts the quote and checks out, directly or after purchase approval. The platform gives
  the reference to one order per quote, and only while the quote is approved and at least one line is
  still as agreed. A second order from the same quote, and orders entered by an administrator, sent
  through the API, reordered or placed with one click, MUST NOT join by themselves; they are linked by
  hand (*Assumptions*).

**Override by hand**

- **FR-019**: While automatic values are on, a user who may edit a project MUST be able to override its
  value, on *New project* and on the project's screen, by entering an amount and a currency, to change
  them, and to return the project to automatic, which keeps the amount as the manual value. A closed project is no exception.
- **FR-020**: An overridden value MUST be marked as entered by hand on the project and in the list. The
  project's screen MUST show the current computed value beside it, under FR-014.
- **FR-021**: Sorting and analytics MUST treat an overridden project like any other with a value.
- **FR-022**: Setting, changing and ending an override MUST each be an entry in the project's history with
  who, when and the manual value before and after. History MUST NOT hold the computed amount.
- **FR-023**: An override MUST be an explicit choice in a request too. While automatic values are off, a
  request that sets an override or returns a project to automatic MUST be refused. A request that writes
  only `value`, as today, MUST succeed and change the manual value: in effect on an overridden project,
  kept but not in effect on an automatic one. Clearing it on an overridden project returns that project
  to automatic, whatever the setting. The answer MUST carry the value in effect.
- **FR-024**: Turning automatic values off MUST keep every override and turning them on again MUST
  restore it.
- **FR-025**: A project merge MUST leave the survivor automatic or overridden as it was, and MUST offer
  the choice between manual values only, as *Edge Cases* says.

**B. Organization roles**

- **FR-026**: System MUST provide a list of Organization roles kept by administrators who may
  configure projects, with names per admin language and the same operations and rules as Project Roles
  and loss reasons (add, rename, archive, restore, delete only if unused).
- **FR-027**: The list MUST be empty on installation and after upgrade; the platform ships no role.
- **FR-028**: A user who may edit a project MUST be able to add and remove its Organizations and set
  their roles on *New project* and, afterwards, on the project's screen, under the rules of today: only
  Organizations within the user's reach, and none removed while a record of it is linked.
- **FR-029**: An Organization MUST have at most one role in a project. A role is always optional.
- **FR-030**: The project MUST show each Organization with its role. The *Projects* section of the
  Organization's screen MUST show the Organization's role in each project listed.
- **FR-031**: An Organization role MUST NOT grant or withdraw any permission.
- **FR-032**: Every Organization of a project, with a role or without, MUST count for who sees the project
  exactly as today (163 FR-004): an administrator limited to some Organizations sees the project only if
  they reach all of them. The project's screen and *New project* MUST say, where an Organization is added,
  that administrators who do not reach it will not see the project; the notice names nobody.
- **FR-033**: Existing requests that name a project's Organizations without roles MUST be accepted
  unchanged and MUST NOT clear the role of an Organization that stays.
- **FR-034**: Every change of an Organization's role MUST be recorded in the project's history, with the
  role's name as it was at that moment.
- **FR-035**: Merging projects and merging Organizations MUST carry the roles as *Edge Cases* says.

**C. Close reasons and reminder**

- **FR-036**: System MUST keep win reasons as a list of their own beside loss reasons, with the same
  operations and rules. The win list MUST be empty on installation and after upgrade.
- **FR-037**: Closing as lost MUST require at least one active loss reason and accept several, each
  once. The optional comment stays.
- **FR-038**: Closing as completed MUST offer the active win reasons, require at least one and accept
  several, each once, on the screen and through the API alike. While there is no active win reason it
  MUST ask for none and accept a request as today.
- **FR-039**: The project MUST show all its close reasons. Reopening MUST clear them and history MUST
  keep them, named from the live list as a loss reason is today.
- **FR-040**: A client that closes a project as lost with one reason as today MUST succeed, and one
  that reads the single loss reason MUST still find one: the first of the chosen, in list order.
- **FR-041**: Loss reasons already recorded MUST be kept.
- **FR-042**: The loss-reasons figure of analytics MUST count a project once under each of its reasons,
  with each share taken of all lost projects, and MUST say that shares can add up to more than 100 %.
- **FR-043**: While at least one Organization role is active, the closing window MUST, for either
  outcome, remind whoever closes the project to complete its Organizations and list them with their
  roles. The reminder MUST NOT block the close, and no notification is sent.

**D. A custom field that is a web address**

- **FR-044**: The operator MUST be able to mark a text custom field as a web address, when creating it
  or later, and to remove the mark. Neither changes stored values.
- **FR-045**: On a project the value MUST be a link, shown to readers and editors alike, that opens in a
  new tab. Other record types that take custom fields MAY show the plain value until they adopt it; a
  customer or an API client is given the stored value as today.
- **FR-046**: Only a whole `http` or `https` address may become a link. On every record type, a changed
  value of a marked field that is not one MUST be refused, naming the field; empty stays allowed unless
  the field is required. A stored value that is not one MUST be shown as plain text. An address with a
  control or format character (such as one that hides text or reverses its direction) MUST be refused. A
  host with characters outside ASCII MUST be accepted, and the link then also shows the host as the
  browser reads it, in its `xn--` form.

**Platform conformity**

- **FR-047**: Parts A, B and C MUST follow the Projects module's own switch: off, none of it answers; on
  again, all of it is back unchanged. Part D belongs to Custom fields, which cannot be switched off.
- **FR-048**: No new permission is introduced. Lists need `projects:configure`; Organizations, roles,
  overrides and closing need `projects:write`; the setting needs `settings:write`, as the module's
  other settings do.
- **FR-049**: New configuration screens MUST be reachable from the command palette, and every new text
  MUST exist in English and Polish, as MUST the module's documentation.
- **FR-050**: Every change to published requests, answers, events and module interfaces MUST be
  additive. A client that ignores this feature MUST work as before on a deployment that has not
  configured it, apart from orders joining a project by themselves (FR-018).

### Key Entities

- **Project**: gains a computed value beside the manual one, what it was computed from (orders or a
  quote), whether it is overridden, and zero or more close reasons in place of at most one loss reason.
- **Project Organization**: an Organization taking part in a project; gains at most one role.
- **Custom field definition**: a text field gains the mark *web address*.
- **Organization role**: name per language, order, archived or not. Platform-wide list.
- **Close reason**: as a loss reason today; belongs to either the win list or the loss list.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a seeded set of at least 50 projects covering every rule of FR-001 – FR-009, 100 % of
  computed values equal the hand-computed ones, in the project, the list and analytics alike.
- **SC-002**: After a link, an unlink or a status change, the list shows the new value within one
  minute, in 100 % of a test run of 100 changes.
- **SC-003**: A viewer without the permission to read quotes cannot obtain the amount of a linked quote
  through any of: project, list, sorting, analytics, history, module interface. This does not cover a linked
  opportunity's own value, which can come from a quote and which CRM already shows to whoever may read
  opportunities; this feature does not change it.
- **SC-004**: From an Organization's screen, a user sees in which role it takes part in each listed
  project without opening the project.
- **SC-005**: A project can be closed with two reasons in under 30 seconds.
- **SC-006**: After the upgrade, with nothing configured, every project shows the same value, reasons
  and Organizations as before, and every existing API request gets the answer it got before, apart
  from added fields and from orders that join a project by themselves.
- **SC-007**: The list of 1 000 projects sorted by a computed value opens in under 2 seconds (163
  SC-008).

## Out of scope

- Widening who sees a project or an Organization: an administrator limited to some Organizations loses
  sight of a project when one they do not reach is added, and cannot add such an Organization. Changing
  that is a separate feature.
- An address pattern that builds a link from an identifier; it may come later.
- Overriding many projects at once, and filtering the list by overridden projects.
- Reminding or notifying anybody else at close.
- Currency conversion.
- Changing how an opportunity's value is computed in CRM.
- Analytics of win reasons, filtering the project list or analytics by Organization role, and a comment
  on completed projects.
- Editing the *members* of a project after its creation on its screen.
- The value-in-effect history over time (what a project was worth on a past day).
- What a deployment adds of its own: the role and reason values, address and postal-code lookup,
  dictionaries kept as custom fields, limiting who can be chosen as a member, importing data from an
  external system, and anything a customer sees of a project.

## Assumptions

- Only an order that carries the quote's reference joins a project by itself; a second order from the quote
  and administrator, API, reorder and one-click orders are linked by hand (FR-018). This is the recommended
  answer to a question put to the owner, whose confirmation is awaited. The alternative is a separate
  feature that lets any order name its quote.
- After Projects was switched off and on again, the list, sorting and analytics may lag by up to an hour,
  while the project's own screen is current when opened (FR-013). This too is the recommended answer to a
  question put to the owner, whose confirmation is awaited. The alternative is a more frequent check, at
  the cost of more load.
- "One currency per project" is the operator's way of working, not something the platform enforces
  today; the platform must still behave when a record breaks it (FR-009).
- A closed project's value keeps following its records, as a closed opportunity's does. A figure frozen
  at close was considered and left out as the larger change.
- One minute (FR-011) is a target set here, not a requested figure.
- *Price* as both a win and a loss reason is two entries, one in each list.
- Sorting by value compares amounts regardless of currency, as today.
- Turning automatic values on can leave a project that has only a manual value without a value in effect.
  This follows from an override being a person's explicit choice; showing the manual value as an
  estimate was offered and not chosen. Such a project can be overridden.
- Existing custom field types (text, number, yes/no, date, one or several choices) show a value as
  plain text; none can be a link. A deployment could do it without this feature by adding a panel of
  its own to the project's screen that reads a text field and renders the link, for that screen only.

## Clarifications

### Session 2026-12-23 — owner's answers

- Q: Do Organizations with a role decide who sees the project? → A: **Yes, today's rule stays for every
  Organization.** An administrator limited to some Organizations loses sight of a project when one they
  do not reach is added; widening reach is a separate feature (FR-032). *Not chosen*: exempting
  Organizations that only take part; letting representatives add Organizations out of their reach.
- Q: Computed or manual? → A: **A setting for automatic values, with the option of a manual override** on
  one project (FR-003, *Override by hand*). *Not chosen*: computed with no override; a choice per
  project without a setting; showing the manual value as an estimate.
- Q: Which quotes count, and which is the latest? → A: **The most recently created one that is not
  canceled or expired; if there is none, the most recently created one whatever its status**
  (FR-005). A lost project so keeps a value. *Not chosen*: never counting canceled and expired ones.
- Q: Which orders count? → A: **All except cancelled ones; with only cancelled orders the quote rule
  applies again** (FR-007). *Not chosen*: a list of counting statuses, as in CRM.
- Q: What is an order's net amount? → A: **The goods, net, before an order discount and without
  delivery**, the basis of a quote's amount (FR-008). *Not chosen*: the whole order without tax.
- Q: Several currencies? → A: **The latest quote's, or the earliest placed counting order's; orders in
  another are left out and named** (FR-009). *Not chosen*: refusing the link; no value.
- Q: One role or several per Organization in a project? → A: **One** (FR-029).
- Q: Is a win reason required on completing? → A: **Yes, once the operator keeps at least one active win
  reason**; integrations must then send one (FR-038).
- Q: How is the reminder at close given? → A: **In the closing window, to whoever closes the project**
  (FR-043). *Not chosen*: a notification to holders of a Project Role.
- Q: How does a custom field become a link? → A: **A text field marked as a web address; people paste the
  whole address** (FR-044). An address pattern may come later and is out of scope.
- Q: Does an order placed from a linked quote join the project by itself? → A: **Yes, when its Organization
  is one of the project's and it is in no other project** (FR-018).

### Settled from existing rules in the same pass

- Values entered before automatic values are turned on do not become overrides: an override is a
  person's explicit choice (FR-004). As for an opportunity, the typed figure is kept apart from the
  choice that puts it in effect.
- A write of `value` alone is not an override, for the same reason (FR-023).
- An order joins at placement only, for a closed project too, and not afterwards for one placed while the
  module was off, as with opportunities and with a quote created from a project (FR-018).
- A merge does not carry an override over, as it does not carry the duplicate's state (FR-025).

## Dependencies

- **Orders** — always present; amounts, statuses, the quote an order was placed from, announcements of
  placement and status changes.
- **Quote Requests** — can be switched off; the published amount and statuses.
- **Custom fields** — always present; part D only.
- **Record merge** (`specs/192-organization-merge/`) — roles and reasons join its rules for projects
  and Organizations.
- **CRM** — not needed; opportunities never count.
