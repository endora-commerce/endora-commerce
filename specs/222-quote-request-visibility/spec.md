# Feature Specification: Quote request visibility setting

**Feature Branch**: `feat/220-quote-request-visibility`
**Created**: 2026-12-22
**Status**: Implemented; owner rulings received 2026-12-23 (Q-2 provisional). Task: Endora Hub `TM-274` (groundwork for `TM-197`)
**Input**: A salesperson with a custom role opened a colleague's quote from a link, although the
list had not shown it. The list had only been **filtered** (*My organizations*); every
administrator holding `rfqs:handle` reaches every organization's quotes (owner ruling, issue #957).
A deployment needs quotes to be private to the people who work on them. Built as an opt-in setting
modelled on `projects.visibility`; the default keeps #957.

## User Scenarios

1. **P1 — a colleague's quote is not reachable.** *Given* the setting is `own`, *when* an
   administrator without `rfqs:see_all` opens, changes, exports or searches for a quote they neither
   raised, nor are assigned to, nor whose organization they are assigned to, *then* every answer is
   the one for a quote that does not exist.
2. **P1 — nobody loses their own work.** The author, the assignee and the organization's assigned
   administrators keep every quote of theirs, on every surface.
3. **P2 — a manager sees everything** with `rfqs:see_all`; `platform_admin` holds the wildcard.
4. **P1 — an upgrade changes nothing** until an operator chooses `own`.

## Requirements

- **FR-001** The setting `quote_requests.visibility` is `everyone` (default) or `own`, one value for
  all sales channels. A write for a single sales channel is refused: it would never be read.
- **FR-002** Under `own`, an administrator without `rfqs:see_all` sees a quote iff it is within
  their organization reach **and** they created it, are its assignee, or are assigned to its
  organization. *My organizations* is the same rule, asked whatever the setting, so an
  administrator's default list never leaves out a quote of theirs.
- **FR-003** The rule only narrows. It never lifts the reach of a sales representative (#305), and
  neither does `rfqs:see_all`.
- **FR-004** A hidden quote answers exactly as an unknown id (404) on every admin route that names
  one — detail, history, line catalogue, party candidates, PDF, and every action — with no partial
  write; it is absent from the list and its totals, global search, the customer screen's list and
  the open-quote counts.
- **FR-005** `quoteRequestReadPort`, `quoteRequestCommandPort` and the custom-field carry apply the
  same rule to the administrator bound to the request, so other modules cannot show a hidden quote.
- **FR-006** The system, a customer and an API key are not narrowed.
- **FR-007** Fail closed: an unreadable setting or permission, a stored value outside the enum and
  an administrator without an id fail the request.
- **FR-008** A figure stored for everybody does not depend on who caused it to be computed: `crm`
  values an Opportunity by all its linked quotes, and names a hidden one to nobody it is hidden from.
- **FR-009** An operator notification goes only to administrators who may see the quote.
- **FR-010** A write that ends the actor's own visibility (an assignment to somebody else) succeeds
  and answers the written quote; the next read is 404.
- **FR-011** In quote-led mode (`specs/209-quote-led-crm/`) an Opportunity whose quote is hidden from
  the reader names neither the quote's number nor its id, in every place CRM shows one; the bell and
  the reminder e-mail decide it for their recipient. A link to a hidden quote is listed as
  unavailable, as any document the reader may not see, and answers 404 to a change or a removal.
  The ids recorded in an Opportunity's history and on such a link stay: they are what was written,
  carry no number, status or amount, and open nothing.
- **FR-012** Work done on an administrator's behalf is narrowed as that administrator is.
- **FR-013** Under `own`, a request that an administrator without `rfqs:see_all` raises the customer's
  way (an order cloned to a quote, a quick order) records them as its creator, so they see it.
  Otherwise nothing is recorded, as before.
- **FR-014** `crm` applies FR-008 and FR-011 only while the setting is `own`; with `everyone` it
  asks `quote_requests` nothing more than before and answers as before, a quote moved beyond a
  sales representative's reach included.

## Decisions

- **D-1** One helper, `services/quote-visibility.ts`, injected as a **required** dependency, so the
  compiler names a site that was not wired. Not a global ORM filter: a filter would also narrow the
  module's own integrity reads.
- **D-2** Who is asking comes from the ambient tenant context, never from a parameter.

## Owner rulings (2026-12-23)

- **Q-1** The assignee sees the quote (FR-002): **yes**.
- **Q-2** Accepted provisionally, to be confirmed in use. A customer's own quote from an organization nobody is assigned to is seen only by
  `rfqs:see_all` holders, and only they are notified of it. An operator turning the setting on must
  give that permission to somebody.

## Out of scope

- The role matrix (`TM-197`); Opportunities (still limited by organization reach only).
- An order placed by an administrator's request from a basket priced by a quote hidden from them is
  refused, as for a quote that is gone. No admin screen does this.
- What CRM stored from a quote stays readable to whoever reads the Opportunity: an automatic title
  holding the quote's number, the value (the quote's own when it is the only document) and carried
  custom fields. Opportunities have no visibility rule of their own yet; the owner left both to
  `TM-197`.
- Impersonation: an administrator who impersonates a customer sees what that customer sees, so also
  shared quotes `own` hides from them (FR-006). It has a permission of its own, and narrowing it would
  break support work: whoever should see only their own quotes should not hold `customers:impersonate`.
- `audit_logs`: a holder of `audit_logs:read` reads its entries, quotes included.
