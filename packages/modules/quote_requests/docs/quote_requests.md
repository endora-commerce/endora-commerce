---
title: Quote requests
description: RFQ lifecycle (draft → quote → accept/reject)
---

# Quote requests (`quote_requests`)

The Quote Requests module implements the B2B negotiation loop.
A customer (or sales representative on the
customer's behalf) drafts a Quote Request, the other side reviews it,
either side may modify the request and require explicit re-acceptance,
and an approved Quote Request can be turned into an order through the
standard checkout. Every transition is captured in an append-only
event log so the customer-facing detail page and the admin detail page
both render the same chronological history.

## Statuses

Seven values. The first six replaced the foundation-era set; `Superseded` came with quotes
based on another one:

- `Created from admin` — prepared by a sales rep / admin, awaiting customer acceptance. A quote
  an operator creates stays **unshared** — invisible to the customer — until it is shared; see
  *Unshared quotes and sharing*. Being shared is a flag beside the status, not a status of its own.
- `Pending` — submitted by the customer, awaiting internal-side response.
- `Approved` — green-lit by the responsible party.
- `Completed` — an order has been placed from this Quote Request.
- `Canceled` — rejected by either party (with optional reason).
- `Expired` — auto-flipped by the expiry worker when the configured threshold elapses.
- `Superseded` — closed by the share of a newer quote based on this one; see
  [Quotes based on another one](#based-on-another). Neither canceled nor expired, and never open again.

`Canceled`, `Completed`, `Expired` and `Superseded` are terminal. Code that reads quote statuses
must expect values it does not know yet: `QuoteRequestStatus` is marked extensible, and an
unknown value is to be treated as closed, neither open nor orderable.

## The admin list: status and origin {#admin-list-status-origin}

The admin list shows one status per quote, and who made the quote in an **Origin** column of its
own. `Created from admin` says who made a quote rather than where it stands, so the list names an
open quote by its state instead:

- **Not shared** — an operator's quote the customer cannot see yet;
- **Awaiting customer** — the customer has the next move: a shared operator's quote, or a request
  the operator answered with a revision the customer has not accepted yet;
- **Pending** — a customer's request waiting for the operator's answer.

A closed quote shows its status. The quote's own screen keeps showing the stored status, and the
list's status filter still offers the stored statuses, *Created from admin* included.

**Origin** is *Admin* for a quote an operator created on the *Create quote request* screen, and
*Customer* for one raised the buyer's way: the customer's own request, *Submit again*, a basket and
a shopping list converted to a quote. **An operator's *Clone to quote* on an order and an operator's
quick-order build read *Customer* today too**: both take the buyer's path, which records the customer
as the quote's creator. It does not change
as the quote moves on, so an approved or expired operator's quote is still *Admin*. The origin
filter beside the status filter narrows the list to either; on the API it is `source=admin` or
`source=customer`, and each row answers `source`. The **Sharing** filter is under *More filters*.

Saved views store the origin filter and the column. A view saved before the column existed keeps
the columns it was saved with; add the column to it from the column picker and save it again.

## Public surface

Customer endpoints require a customer session, and the three that create a
quote request or fill a basket also an organization permission of the
member's role — see *Organization permissions*; admin endpoints that change
something are gated by `rfqs:handle`, and the admin reads accept `rfqs:read` or
`rfqs:handle` — see [Read-only access](#read-only-access). PATCH-shaped endpoints accept `If-Match`
versions for optimistic concurrency, and customer accept/reject
revision additionally pin `expectedRevisionNumber`.

An admin write — create, modify, share, change parties, approve, cancel,
assign — that has been saved always answers success. Its answer (the quote as
written and, on the create, the warnings) is built before the change is saved,
so a write that answers an error changed nothing, and retrying a create that
answered an error makes one quote request, not two.

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `GET /api/v1/quote-requests` | customer | List visible Quote Requests (the *Administrator* role expands to whole-org visibility — see *Visibility model*), newest received first: by the moment an operator shared the quote, else by its creation. Unshared quotes are never listed. Optional `section=current\|closed` — see [Current and closed quotes](#customer-sections). |
| `GET /api/v1/quote-requests/:id` | customer | Detail with optional `comparisonAgainstLastSeen` block while awaiting acceptance. |
| `POST /api/v1/quote-requests` | customer | Create + submit in one call. Needs `quote_requests.create`. |
| `PATCH /api/v1/quote-requests/:id` | customer | Edit a Pending RFQ that the internal side has not yet revised — see *Customer draft edits*. |
| `POST /api/v1/quote-requests/:id/accept-revision` | customer | Accept the seller's latest revision (also covers `Created from admin`). Needs an offer from the seller with every line priced — see *Agreed prices*. |
| `POST /api/v1/quote-requests/:id/reject-revision` | customer | Reject the latest revision with optional reason. |
| `POST /api/v1/quote-requests/:id/resubmit` | customer | Clone an old Quote Request into a new Pending one at the customer's current prices. Needs `quote_requests.create`. |
| `POST /api/v1/quote-requests/:id/convert-to-order` | customer | Seed the customer's cart from an Approved RFQ at the agreed unit prices and return the checkout URL. Needs `carts.create`. |
| `GET /api/v1/admin/quote-requests` | admin | One page of the list, scoped by sales-rep assignment. The server applies `assignmentScope`, `organizationId`, `status`, `q` (business id, organization or customer name, or a whole id), `sharing` (`unshared` or `shared`; absent = both), `source` (`admin` or `customer`; absent = both — see *The admin list: status and origin*), `sort` (`updatedAt` or `total`, `asc` / `desc`) and the page (`page`, `pageSize` up to 200, default 25); `pagination` carries `page`, `pageSize` and `total`. |
| `GET /api/v1/admin/quote-requests/:id` | admin | Detail with full actor identity in the event log, and per line the reference price and the customer's proposal — see *Reference price*. |
| `GET /api/v1/admin/quote-requests/:id/history` | admin | The request's history as readable entries — see *History*. |
| `GET /api/v1/admin/quote-requests/:id/line-catalog` | admin | The identification data of the quote's lines (product code, thumbnail, attribute cells, kind) — see *Line catalogue*. |
| `POST /api/v1/admin/quote-requests/line-catalog` | admin | The same for lines not saved yet, 1–200 per request. Needs `catalog:read` as well. |
| `POST /api/v1/admin/quote-requests/accessory-suggestions` | admin | The accessories of a batch of products, for the representative to add — see *Accessory suggestions*. Needs `catalog:read` as well. |
| `POST /api/v1/admin/quote-requests` | admin | Create on customer's behalf → status `Created from admin`, unshared. Lines may be left without a price. With `baseQuoteRequestId`, a quote based on another one — see [Quotes based on another one](#based-on-another). |
| `GET /api/v1/admin/quote-requests/create-defaults` | admin | `{ validityDays }` — the default validity a new quote starts with (`null` = no deadline). |
| `GET /api/v1/admin/quote-requests/:id/derivation-draft` | admin | The prefill of a new quote based on this one. Reads only. |
| `PUT /api/v1/admin/quote-requests/:id/base-quote-choice` | admin | `{ onShare }` (`close` or `keep_open`): what sharing this draft does to its base quote. Optional `If-Match`. |
| `POST /api/v1/admin/quote-requests/:id/share` | admin | Share an unshared quote with its customer — see *Unshared quotes and sharing*. Optional `If-Match`; optional body `confirmedBaseQuoteStatus` for a quote based on another one. |
| `PATCH /api/v1/admin/quote-requests/:id` | admin | Modify a Pending or Created from admin RFQ → triggers customer re-acceptance (an unshared quote: nobody is told). |
| `GET /api/v1/admin/quote-requests/:id/items/:itemId/variants` | admin | The variants an operator can set on a line — see *The variant of a line*. |
| `PUT /api/v1/admin/quote-requests/:id/items/:itemId/variant` | admin | `{ variantId, expiresInDays? }`: set the variant of a line that has none, and optionally a later validity date. Optional `If-Match`. |
| `POST /api/v1/admin/quote-requests/:id/approve` | admin | Approve a Pending RFQ whose every line has an agreed unit price. |
| `POST /api/v1/admin/quote-requests/:id/prepare-customer-basket` | admin | Seed the basket of the customer who owns an Approved RFQ at the agreed unit prices, replacing what it held, for that customer to check out. The basket is the one of the channel the request was raised on. The same rules as the customer's own conversion; audited as `quote_request.prepare_customer_basket`. |
| `POST /api/v1/admin/quote-requests/:id/cancel` | admin | Cancel with optional reason. |
| `POST /api/v1/admin/quote-requests/:id/assign` | admin | Set `assignedAdminUserId` (informational). |
| `POST /api/v1/admin/quote-requests/bulk/assign` | admin | Assign up to 200 quotes to one person in one request — see *Assigning quotes in bulk*. |
| `GET`, `POST /api/v1/admin/quote-requests/list-views`; `PATCH`, `DELETE …/list-views/:id` | admin | Saved views on the quote request list — see *Saved views*. |
| `GET /api/v1/admin/sales-reps/:adminUserId/organizations` | admin | Reverse view — organizations a rep is responsible for, with the count of open quote requests in each. |
| `GET /api/v1/storefront/settings/quote-requests` | public | Returns the two storefront visibility flags. |
| `GET /api/v1/quote-requests/price-negotiation` | customer | The signed-in customer's own effective price-negotiation value — see *Price negotiation lock*. |
| `GET` / `PUT /api/v1/admin/organizations/:id/quote-price-negotiation` | admin | Read / set an organization's price-negotiation value. Read needs `customers:read`, write `customers:manage`. |
| `GET` / `PUT /api/v1/admin/customers/:id/quote-price-negotiation` | admin | Read / set a customer account's override, with the resulting effective value. Read needs `customers:read`, write `customers:manage`. |

A quote request holds at most **1,000 lines**. The customer's create and draft edit and the
operator's create and edit refuse a longer list with `400 VALIDATION_FAILED`. Those four writes
take a request body of up to **4 MiB** (the customer's) and **8 MiB** (the operator's); an
ordinary 1,000-line request with 200-character notes is about 0.31 MiB. A larger body is refused
with `413 QUOTE_REQUEST_TOO_LARGE`, whose message tells the user to shorten the notes or split the
quote into several; the admin's create and modify forms show it and keep what the user typed.
Every other route keeps the server's default of 1 MiB.

The customer's 4 MiB is the limit for the shop's own programs — integrations that call the API
directly. The reference storefront's quote form sends a draft of up to **900 KiB** (about 0.9 MB):
it submits through a Next.js server action, and Next refuses an action body over 1 MB before the
API is called. A larger draft is not sent; the form shows the same sentence as
`QUOTE_REQUEST_TOO_LARGE` and keeps the lines and the note. An ordinary 1,000-line draft with a
2,000-character note is about 93 KB.

The three endpoints that assign a sales representative *to* an organization —
`GET`, `POST` and `DELETE` under
`/api/v1/admin/organizations/:id/sales-reps` — belong to the **organizations**
module and are gated by `organizations:assign-sales-rep`, not by `rfqs:handle`.
They used to be registered here, and the split is not cosmetic: assigning a
representative qualifies an organization, so it must keep working when quote
requests is switched off, and it cannot be gated by a permission code declared
by a module that can disappear. The one endpoint left above is the one that
reads a quote request, and it is gated by this module's codes (`rfqs:read` or
`rfqs:handle`) precisely so that it disappears with this module.

## Unshared quotes and sharing {#unshared-quotes-and-sharing}

A quote an operator creates for a customer — on the *Create quote request*
screen, whichever screen opened it, a CRM opportunity included — starts
**unshared**: the customer cannot see it until an operator shares it. The
operator can build it over several sittings and share it with one action when
it is ready. A request a customer submits, an order's *Clone to quote* and the
operator's quick-order build take the buyer's path and are visible to the
customer at once, as before. Operator quotes that existed before this
behaviour was installed stay visible: the migration marks every existing quote
shared.

The Admin UI marks an unshared quote with the **Not shared** badge on its
screen and in the list, and its screen says under the header that only your
team can see it and the customer is not notified until it is shared. The list's
**Sharing** filter, under *More filters* (`sharing=unshared` or `shared` on the API), narrows it to
unshared or shared quotes.

### While a quote is unshared {#while-a-quote-is-unshared}

- **No customer can see it.** It is left out of every customer read: the
  requester's own list, an Organization *Administrator*'s, a roll-up login's,
  and the lists the `customers` module reads, the quote requests tab of a
  customer's screen in the Admin UI included — operators find unshared quotes in the quote request list. Its
  address and every customer action on it (edit, accept, reject, resubmit,
  convert to a basket, and the `carts` module's
  `POST /api/v1/cart/from-quote-request/:id`) answer `404`, exactly as for a
  quote that does not exist, and change nothing.
- **Nobody on the buyer side is told.** Creating, modifying and cancelling it
  record no customer notification on any channel.
- **It never expires**, by inactivity (`expiry_days`) or otherwise.
- **Every edit the Admin UI allows is allowed**, and each is recorded in the
  History. Its lines may stay without a price.
- **Its validity is a number of days, not a date.** The date is written when
  it is shared — see *Validity date*.
- **Its PDF can be exported, not sent.** *Send PDF to customer* is not offered,
  and the send route answers `409 RFQ_NOT_SHARED` — see *Quote PDF*.
- **Cancelling it** tells nobody, and it stays invisible to the customer.

### Sharing {#sharing}

**Share with customer** is the primary action on an unshared quote's screen.
It asks first — naming the customer and the validity the share will write —
and calls `POST /api/v1/admin/quote-requests/:id/share`. Anyone holding
`rfqs:handle` who can see the quote's Organization may share it. A share:

- makes the quote visible to the customer, who can accept or reject it like
  any quote an operator prepared;
- writes the validity date: the moment of sharing plus the quote's days, or no
  date;
- records a *Shared with the customer* entry in the History — who shared it
  and when — and sends the *quote prepared* notification
  (`quote_request_customer_prepared`) to the buyer side, once, on the channels
  under *Notifications*;
- is final. A shared quote does not return to unshared; later changes of its
  lines or prices are revisions the customer is told about, as before.

The customer's own history of the quote starts at the share. The admin History
keeps the edits made before it.

A share is refused, with nothing written and nobody told, when:

| Situation | Answer |
| --- | --- |
| The quote is already shared — a quote a customer submitted and an operator quote from before this behaviour included | `409 RFQ_ALREADY_SHARED` |
| The quote is no longer `Created from admin` (it was cancelled or expired) | `409 RFQ_NOT_QUOTED` |
| The quote is `Superseded` | `409 RFQ_SUPERSEDED` |
| `If-Match` names an older version | `409 VERSION_CONFLICT` |
| A line has no agreed unit price | `409 QUOTE_INCOMPLETE`; `details.code` is `share` and `details.lines` names each such line (`id`, `position`, `productName`, `variantLabel`, `groupName`) in display order |
| A line of a product sold in variants names none, or one that was deleted | `409 QUOTE_LINE_VARIANT_MISSING`; `details.lines` names each such line in the same way |
| The customer account no longer belongs to the quote's Organization, was deleted or anonymised, or is blocked | `409 RFQ_SHARE_CUSTOMER_UNAVAILABLE`; `details.code` is `not_member`, `inactive` or `blocked` |
| A module's hook refuses it | the hook's own status, code and `details` — see [Hookable action](#hookable-action) |
| The share would close the quote's base quote, which the customer accepted after the confirmation showed another status | `409 RFQ_BASE_QUOTE_ACCEPTED`; `details.status` is the base quote's status — see [Quotes based on another one](#based-on-another-share) |

A quote of an Organization the caller may not see answers `404`. Two shares of
the same quote at the same moment are serialised: the second answers
`409 RFQ_ALREADY_SHARED`, and the customer is told once.

**Create and share.** The *Create quote request* screen has two buttons.
**Save without sharing** creates the quote unshared. **Create and share** creates it
and shares it in one step, after the same question; it is disabled while a
line has no price. When the share part is refused, the quote stays unshared
and the operator lands on it with the refusal shown. When the create answers
warnings — products the customer cannot buy on the chosen channel — nothing is
shared: the screen lists the warnings and offers **Share with customer** for
the quote just created.

### Hookable action {#hookable-action}

Sharing is declared hookable, so another module — a deployment's overlay
module or an installed package — can refuse a share, for example while an
internal approval is still pending. Register a command hook against the ref in
`QUOTE_REQUEST_HOOKABLE_ACTIONS` (`@endora-commerce/contracts`) and list
`quote_requests` in your manifest `dependencies`. How hooks run, are ordered
and are refused is on the *Command Bus* architecture page. The admin's
*Command hooks* screen lists the action and the hooks registered on it.

| Action | Ref | Written by | Hook data |
| --- | --- | --- | --- |
| `quote_request.share` | `QUOTE_REQUEST_HOOKABLE_ACTIONS.share` | `POST /api/v1/admin/quote-requests/:id/share`, which *Create and share* calls too | `quoteRequestId`, `organizationId`, `customerAccountId`, `salesChannelId`, `currentRevisionNumber`, `expiresAt` |

Only `beforeCommit` is offered, so a share writes no outbox row. The data type
is `QuoteRequestShareHookData`: ids, a revision number and a date, nothing of
the lines or prices. `expiresAt` is the validity date the share is writing, or
`null`; `salesChannelId` is `null` for a quote with no channel. A hook that
needs the lines reads them through `quoteRequestReadPort.listItems` — a share
changes no line.

- **When it runs.** Inside the share's transaction, after the built-in
  refusals above have passed and the quote has been written shared, before the
  audit entry and the commit.
- **Refusing.** Throw a `CommandHookRefusal`
  (`@endora-commerce/platform/commands`) with a code your own module declares
  in its manifest `errorCodes`, and a sentence for it in your own bundle. The
  whole share is rolled back — the quote, the History entry and the
  notification records — so the quote stays unshared and nobody is told. The
  caller receives your status, code and `details` unchanged, and the Admin UI
  shows your translated sentence.
- **Refusals reach an administrator.** The message and `details` go to the
  administrator who pressed *Share* as they are thrown: no secrets,
  credentials, tokens or internal URLs, no stack traces, and no data of any
  Organization but the quote's own.
- **One second at most.** The hook runs while the share holds a lock on the
  quote and an open transaction, so every other write to that quote waits for
  it. Keep it well under 100 ms; one second is the budget for all of it. Do no
  external I/O (HTTP, a mail server, a queue) without a timeout that fits
  inside that budget, and prefer reading your own tables. A hook that cannot
  decide in time refuses with its own code rather than holding the lock.
- **Writing.** Only your own module's tables, on `ctx.em`, naming what you
  wrote with `ctx.noteAuditChanges`.

No other write of this module is hookable.

## Quotes based on another one {#based-on-another}

A representative who has to change a quote the customer has already seen — other quantities,
another product, a better price — can create a **new quote based on it** rather than revising it.
The new quote, the *derived* quote, starts from the old one, its *base* quote: it gets its own
number, and the two are linked both ways. When the new quote is shared, the base quote can be
closed as `Superseded`, so the customer can no longer accept or order it at the old prices.

### Creating one {#based-on-another-create}

**New quote based on this one** is the first item of the **More** menu on a quote's screen, in every
status, shared or not, and a quote can be the base of any number of quotes. It needs `rfqs:handle`
and access to the quote's Organization; anybody else is answered as if the quote did not exist. It
opens the *Create quote request* screen filled from the base quote. Nothing is stored until you save,
and leaving the screen records nothing on the base quote.

- **Copied**: the buyer Organization, contact, branch and payer (each while it is still eligible;
  otherwise the picker asks), the currency, the sales channel, the header note, the custom-field
  values, the line groups and separators, and every line with its product, variant, packaging,
  quantity, the customer's line note, your line description, position and agreed price. A line
  whose product you may no longer use is left out, and the screen names it.
- **Not copied**: the customer's own remarks (the header note is copied only when an operator wrote
  it; a note an operator changed counts as theirs), the customer's proposed prices, the validity
  date (the new quote starts with the default validity, counted from its own share), the revision history and the reference prices. The
  new quote captures reference prices of its own, so its shown discount can differ from the base
  quote's for the same agreed price. A sales channel in another currency clears the copied prices,
  and the screen says so.
- **Assigned to you**, as the representative who created it.
- **The base quote's project.** When the base quote is in a project, the new quote joins it if you
  may link it there; the Projects module's page describes the rule. Otherwise the quote is created
  without the link and the screen says so, unless you may not see that project.

The link is set once, when the quote is created, and is never changed or removed. The buyer
Organization of a quote based on another one cannot be changed, nor the buyer of a quote that has
derived quotes: the create screen locks the branch, and the API refuses with
`422 RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH` on the create and
`409 RFQ_BASE_QUOTE_ORGANIZATION_FIXED` on a change of parties. Contact and payer changes still pass.

The customer's **Submit again** sets the same link to the quote it was submitted from, and never
closes or asks about it. The new request keeps the earlier quote's representative, unless the
Organization has representatives of its own who handle quotes and that person is not one of them:
then, as for any other request, nobody is assigned until an operator or a module's routing does it. A representative who is no
longer active, may no longer handle quotes or no longer reaches the Organization is not kept, and
the request is unassigned. Requests submitted again before this behaviour was installed got the link
from their recorded source, where that source still exists in the same Organization.

### Sharing: close the base quote or keep it open {#based-on-another-share}

While the base quote is open, the create screen and the draft's screen offer a choice, saved with
the draft:

- **Close the base quote when this quote is shared** — preselected. It becomes `Superseded`, and
  the customer can no longer accept or order it. Until then it stays valid.
- **Keep the base quote open** — the customer can accept and order both.

Creating, editing or discarding the draft changes nothing on the base quote; only the share closes
it. You may change the choice until the draft is shared. When the base quote is already closed, no
choice is offered and its status does not change — also on a draft made while it was open and closed
since, for example by the share of another quote based on it: the draft then says the base quote is
already closed, and its share question says nothing about closing it.

Once the quote is shared, *Related quotes* says what its share did: the base quote was closed as
`Superseded`, was kept open, or was already closed.

The create screen's banner says what sharing will do to the base quote, following the choice. The
share confirmation — of **Share with customer** and of **Create and share** — names the base quote
and says what will happen to it, in a paragraph of its own. A share that closes the base quote does both in one write:
the new quote is shared and the base quote becomes `Superseded`, or neither happens. The customer
is told about the new quote by the usual *quote prepared* notification and gets no separate message
about the closure.

- **Accepted in the meantime.** If the customer accepted the base quote after the confirmation
  showed you its status, the share is refused with `409 RFQ_BASE_QUOTE_ACCEPTED` and changes
  nothing. The question is asked again and says first that the customer accepted the base quote in
  the meantime: confirm again to close the accepted quote, or switch the choice to keep it open.
- **API clients send `confirmedBaseQuoteStatus`.** The body of `POST …/:id/share` takes the base
  quote's status as your user was shown it (`baseQuote.status` of the detail). Without it, a share
  that would close an `Approved` base quote is always refused with `RFQ_BASE_QUOTE_ACCEPTED`; read
  `details.status`, confirm with your user, and send the share again with
  `confirmedBaseQuoteStatus: "Approved"`.
- **Already ordered.** A base quote an order has been placed from counts as completed, even before
  its status says so: it is not superseded.
- **Limit: an order that used the base quote only through basket lines.** Only an order placed from
  the base quote itself counts. An order placed from another quote, with a basket line agreed on the
  base quote, does not stop the base quote from becoming `Superseded`: an order line keeps no quote.
  Placement itself stays safe: a placement and a share that closes the base quote never both go
  through, and a basket that relies on a `Superseded` quote is refused at checkout.
- **Changed while starting.** A choice switched to *close* while the share was starting answers
  `409 VERSION_CONFLICT`; share again.
- **Final.** Neither the share nor the closure can be undone, and cancelling, rejecting or the expiry
  of the new quote does not reopen the base quote. To offer it again, create a new quote based on
  either of them.

### The Superseded status {#superseded}

A `Superseded` quote is closed and final: never counted as canceled, expired or open, and left alone
by the expiry worker. Its name is shown on both quote screens, in both lists and on the PDF, and the
admin list, its filter and saved views offer it.

| Refused with `409 RFQ_SUPERSEDED` | Still available |
| --- | --- |
| Admin: modify, approve, cancel, share, change of parties, sending the PDF, preparing the customer's basket. Customer: accept, reject, draft edit, converting to a basket. | Reading, PDF download, assignment, custom fields, *New quote based on this one*, and the customer's *Submit again* |

A basket that relies on its prices is refused at checkout with `410 QUOTE_VALIDITY_ENDED`,
`details.code` `superseded`. The customer reads *This quote was replaced by a newer one.*

**What a reader does with it**: open the newer quote from the link on the quote's screen —
*Replaced by* in the Admin UI's *Related quotes*, *Newer quote* in the customer's account — and work
with that one.
A customer who may not open the newer quote sees the status and the notice without a link, and asks
their representative.

### What each reader sees {#based-on-another-visibility}

- **Admin screen.** A derived quote shows *Based on* with the base quote's number and status; a base
  quote lists its *Derived quotes*, newest first, quotes submitted again included, and a
  `Superseded` one names the quote that *Replaced* it, there only, not again among its derived
  quotes. The History holds *New quote created based on
  this quote* and *Superseded by a newer quote*, each with the other quote's number as a link, on the
  base quote, and *Created based on quote …* on the derived one.
- **Customer's account.** Nothing of an unshared derived quote shows anywhere: no link, number,
  count, history entry or notification. Once it is shared, each quote links the other and both
  history entries appear, dated at the share. Limit: under *Newer quote* the newer quote shows its
  plain status, such as *From your account manager*, where the list and the quote's own page say
  *Awaiting your acceptance*.
- **A quote the reader may not open** is never named by number or link. The administrator reads one
  sentence, *A related quote exists outside your access.*, and never a count; the customer reads
  nothing, and a `Superseded` quote says it was replaced, without a link.
- **With `quote_requests.visibility` set to `own`** (see
  [Who sees a quote request](#who-sees-a-quote-request)), a related quote the setting hides from an
  administrator without `rfqs:see_all` is one they may not open, exactly as above: not named, no
  status, no link, in the panel, the history and the share confirmation. Sharing never closes a base
  quote the administrator does not see, and a quote cannot be based on one: the prefill and the
  create answer as for an unknown quote.

**Ids withheld.** The replies leave out the id of a quote the reader may not open — read these
fields as optional:

| Reply | Field | Left out |
| --- | --- | --- |
| Admin detail, `events[].payload` | `sourceRfqId`, `newRfqId`, `baseRfqId`, `supersededByRfqId` | when the caller may not read the quote it names |
| Admin history | `relatedQuoteRequestId` | `null` when the caller may not read the quote |
| Customer detail, `events[].payload` | `sourceRfqId`, `newRfqId` | when the user may not open the quote it names; they used to be sent always |
| Customer detail, `events[].payload` | `baseRfqId`, `supersededByRfqId` | always |

### For integrations {#based-on-another-api}

`RelatedQuote` is `{ id, businessId, status }`.

| Reply or body | Field | Meaning |
| --- | --- | --- |
| Admin detail | `baseQuote`, `baseQuoteOutOfReach` | the base quote, or `null`; `true` when one exists the caller may not read |
| Admin detail | `derivedQuotes`, `derivedQuotesOutOfReach` | readable derived quotes, newest first; `true` when at least one is not readable |
| Admin detail | `baseQuoteOnShare` | before the share: `close`, `keep_open`, or `null` when the share would not close the base quote; once shared, what the share did: `close` only when it closed the base quote, `keep_open` when it left open a base quote it could have closed (open, of the same Organization, in the administrator's reach), `null` otherwise |
| Admin detail | `supersededAt` | when the quote became `Superseded` |
| Admin history | `relatedQuote` | the quote an entry names, or `null` |
| Customer detail | `baseQuote`, `derivedQuotes` | only quotes this user may open; no flag tells that another exists |
| Admin create body | `baseQuoteRequestId`, `baseQuoteOnShare`, `items[].baseLineId` | the base quote, the choice (default `close` while the base is open), and the base line a line was carried from — its variant and packaging are copied from that line |

`quoteRequestCommandPort.create` accepts the same three fields and checks no reader. The choice route
refuses with `404 NOT_FOUND` (unknown, or the base quote out of reach), `409 RFQ_ALREADY_SHARED`,
`409 RFQ_NOT_QUOTED`, `409 RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE` (no base, or it is closed) and
`409 VERSION_CONFLICT`.

**Events.** `rfq.created_by_admin.v1` carries `baseQuoteRequestId`. A closure emits
`rfq.superseded.v1` — `rfqId` (the base quote), `supersededByRfqId`, `organizationId` — once, after
the share commits, whether or not anyone listens. It is an in-process event, not offered to
outbound webhooks. A subscriber that tells a customer anything checks first that both quotes are
shared with the customer.

### With modules switched off {#based-on-another-off}

- **Quote Requests off**: the action, both routes, the fields and the links are gone, and no closure
  happens. Stored links, choices and `Superseded` statuses are kept, and are back when the module is.
- **CRM off, or its quote-led mode off**: the base quote is closed exactly the same. What the CRM
  does about it is described under the `superseded` trigger on the CRM module's page.
- **Projects off**: the new quote is created without the base quote's project, and is not linked
  later.

## Parties: branch, contact and payer {#parties}

`specs/199-quote-request-parties/`. Every quote names three parties:

- the **branch** — the quote's Organization (`organizationId`), which buys;
- the **contact** — the customer account the quote is for (`customerAccountId`): an account of the
  branch, or of the head office (the root of the branch's tree) when that account has subtree
  roll-up visibility;
- the **payer** — the Organization that pays (`payerOrganizationId`).

**Payer candidates and the preset.** The payer is one of the branch's candidates, in this order:
its payer links from `related_payers` that are usable on the quote's channel now, and the branch.
One usable link presets the payer to it; several links leave the payer empty for the operator to
pick (an operator's create then has to name one, `422 RFQ_PAYER_REQUIRED`); no link presets the
branch. A head office pays for a branch only through a payer link, as on any order: without one it
is not a candidate (issue #3309). With `related_payers` off, there are no links. `GET /api/v1/admin/quote-requests/party-candidates` lists the candidates, the
contacts and the preset for the create and change screens, and
`GET /api/v1/admin/quote-requests/branch-search` finds a branch by name or tax ID across the trees
the representative reaches. Each branch comes with its head office; one the representative does not
reach is given by its name alone (`{ name, outOfReach: true }`). Searching for a head office out of
reach still finds the branches in reach below it. Both routes need `rfqs:handle`.

**When the payer is fixed.** On a draft the payer may change. It is fixed (`payerFixedAt`) by the
seller's first response on a shared quote — the share of an operator's quote, the first modify or
approval of a customer's request — and is never changed afterwards except by an Organization
merge. A payer that has stopped being a candidate is refused at that moment
(`422 RFQ_PAYER_NOT_CANDIDATE`, token `stale`) until the operator picks a current one.

**Who pays for the order.** An order placed from the quote is paid by the payer the quote names. The
checkout keeps that payer and offers no other, and an order naming another payer, or none, is
refused (`422 QUOTE_PAYER_NOT_USABLE`, token `mismatch`). When the named payer cannot pay now, the
order is stopped and the checkout says what to do:

| Token | When | The buyer is told |
| --- | --- | --- |
| `not_usable` | The payer has no usable link to the buyer any more, is a head office named without a link, or `related_payers` is off. | To contact the seller. |
| `not_permitted` | The buyer's role does not allow ordering with a payer. | To ask a person whose role does. |
| `choose_in_cart` | The basket is bought for a different payer than the quote's, or the link is on the payer's terms and the basket is not bought for it. | To choose *Buying for* in the basket. |

`POST /api/v1/orders/preview-total` answers the same beforehand as `quotePayer`. A quote that names
no payer — one from before quotes had a payer, or with several links and none picked — leaves the
choice to the buyer, as on any order. A payer cannot be changed once it is fixed, so for a stopped
order add the payer link, or make a new quote from this one with the right payer.

**Changing the parties.** `PATCH /api/v1/admin/quote-requests/:id/parties` (`rfqs:handle`,
`If-Match`) takes `customerAccountId`, `organizationId` and `payerOrganizationId`, at least one. It
runs the hookable Command `quote_request.change_parties` and answers the admin detail. The branch
changes only on an unshared quote and only to a branch assigned to the quote's channel, for which
the quote's payer may pay too — so a draft whose branch pays for itself does not move to a sister
branch, and that branch needs a new quote; the payer
changes only while it is not fixed, or fills an empty one; the contact changes while the quote is
open, and on an `Approved` quote only from a contact who is not a member of the branch (a
head-office account, an account that left the branch, or a deleted one) to an eligible member of
the branch (so the branch can order it). A contact change on a shared quote tells the new contact alone
(*quote prepared*); the previous one is told nothing. Each refusal answers
`409 RFQ_PARTY_CHANGE_NOT_ALLOWED`, `422 RFQ_PAYER_NOT_CANDIDATE` or
`409 RFQ_SHARE_CUSTOMER_UNAVAILABLE` with a `details.code` token.

**What each side reads.** The detail replies carry `parties` (branch, contact with its role and
status — `active`, `inactive`, `blocked` or `left` — payer with its kind and address, and
`payerFixedAt`) and the quote's `currency`. The admin reply adds `payerChangeable` (`fill`, `open`
or `none`). A payer whose Organization was deleted stays named, marked `deleted`. A customer reads
the payer only once it is fixed. The payer's address is its default billing address, or the one
address a payer link allows. The admin list filters by `payerOrganizationId`, `customerAccountId`
and `currency`, and each row names the payer and the contact. The admin History names each party
a change replaced and set; a previous branch the operator does not reach is shown without its
name. The customer's History shows only "contact person changed", without names, and never a
payer fill.

**Currency.** A quote stores its currency (`currency`) at creation: the default currency of its
sales channel. It is not derived again, and the PDF prints in it.

**Converting and ordering.** A quote converts on the channel it was raised on: the buyer's basket
of that channel, in its currency. When the buyer converts from another channel, `checkoutUrl` is
the absolute checkout on that channel's own **Storefront URL** (`sales_channels.storefront_url`,
never `STOREFRONT_BASE_URL`). The address must be an `https://` origin (`http://` only outside
production) with no user name, path, query or fragment; a channel with no such address answers
`409 RFQ_CHANNEL_MISMATCH` and nothing is written. On the request's own channel `checkoutUrl`
stays relative. `orders` refuses to place a basket made from a quote with a
delivery method in another currency (`409 ORDER_CURRENCY_MISMATCH`). A head-office contact who is
not a member of the branch cannot convert. *Prepare customer basket* is refused for any contact
who is not a member of the branch (a head-office account, one that left the branch, or a deleted
one): the branch orders, or the operator first changes the contact to a branch account.

### Filling quotes that exist at the upgrade {#parties-fill}

Quotes created before this feature have a branch and a contact (their Organization and customer
account) but no payer. The operator fills it once, after the upgrade:

```bash
pnpm run cli quote_requests parties-fill            # dry run: lists each quote and its payer
pnpm run cli quote_requests parties-fill --apply    # writes
```

The dry run writes nothing. `--apply` gives each quote with an empty payer the branch's preset as
of today, through the Command `quote_request.fill_parties`: a system actor, one *Payer set*
History entry per quote and no notification. A branch with several payer links stays empty; the
operator picks the payer on the quote. Each quote left empty is listed with its reason (several
payer links, the branch no longer exists, a payer was set meanwhile). A quote that fails is listed
with its error code, the run goes on with the others and exits `1`; run it again to retry. A
second run changes nothing already filled.

## Agreed prices

A Quote Request becomes an order only at unit prices the seller agreed. A
line's agreed unit price is set by an operator — when revising a request
(`PATCH /api/v1/admin/quote-requests/:id`) or when creating one on a
customer's behalf — and is empty until then. An empty agreed price is never
read as a number: nothing falls back to zero, to the customer's desired price
or to the list price.

Three operations depend on it, and each answers `409` when the rule is not
met:

| Operation | Refused when | Code |
| --- | --- | --- |
| `accept-revision` | The seller has made no offer to accept: the request is not `Created from admin` and is not awaiting the customer's acceptance of a seller revision. | `RFQ_NOT_QUOTED` |
| `accept-revision` | The seller's offer leaves a line without an agreed unit price. | `QUOTE_INCOMPLETE` |
| admin `approve` | Any line has no agreed unit price. | `QUOTE_INCOMPLETE` |
| `convert-to-order` | Any line has no agreed unit price. | `QUOTE_INCOMPLETE` |
| admin `share` | Any line has no agreed unit price (`details.code` `share`, the lines named). | `QUOTE_INCOMPLETE` |

What this means in practice:

- An operator who wants to approve a request as the customer raised it prices
  every line first, then approves. There is no "approve at the list price"
  shortcut.
- The rules are about a **missing** price. An agreed unit price of exactly
  `0` that an operator entered — a free sample line — is an agreed price like
  any other, and such a request can be accepted, approved and ordered.
- **A unit price has up to four decimal places.** An agreed or a desired unit
  price may be typed as `0.0125`; a fifth place is refused with
  `400 UNIT_PRICE_PRECISION_EXCEEDED` (*A unit price may have at most four
  decimal places.*), never rounded. The price is stored as typed
  (`numeric(14,4)`), reaches the basket and the order unrounded, and only a
  line's value — the unit price × the quantity — is rounded to two places,
  once: 0.0125 for 10 000 pieces is 125.00. The screens and the PDF show a
  unit price with its significant places, up to four.
- **Every price on a request is in one currency: the default currency of the
  sales channel the request was raised on.** It is decided once, when the
  request is created — by the customer or by an operator on their behalf — and
  every later write of its lines (a draft edit, a seller revision, a
  resubmission) keeps it, so one request never mixes currencies. Each line
  stores it as `lineCurrency`. A resubmission copies the source request's
  lines, prices included, so it keeps their currency even when it is raised on
  a channel whose default currency differs: relabelling the currency would
  change what those prices mean. A request with no channel, raised before
  requests recorded one, is in PLN. Requests created before this rule stay in
  the currency they were stored with (PLN), whatever their channel's currency.
- An operator may **create** a quote with lines that have no price yet, and
  finish it later: it stays unshared, and sharing it is refused until every
  line is priced. A request a customer submits keeps the rules above.
- `reject-revision` is not affected: a customer can still withdraw a request
  the seller has not answered yet.
- A request that reached `Approved` with an unpriced line before these rules
  existed cannot be converted into an order. Its lines can no longer be
  edited, so the way forward is `resubmit`, which raises a new request for the
  seller to price.

## The variant of a line {#line-variant}

A product sold in variants is quoted as one of them, so that the order made from
the quote says what to ship. The line keeps the variant's name
(`variantLabel`, for example `Colour: Red · Size: M`), written when the variant
is put on the line, in the language the product's name is kept in.

- **A customer's request** names the variant of every such line. A line without
  one is refused with `422 PRODUCT_VARIANT_REQUIRED`, and one whose variant was
  deleted or belongs to another product with `422 PRODUCT_VARIANT_NOT_FOUND`.
- **An operator's line** may be saved without a variant, as it may be saved
  without a price. Sharing the quote, approving it and preparing the customer's
  basket are then refused with `409 QUOTE_LINE_VARIANT_MISSING`, which names the
  lines.
- **The detail screen marks such a line** *No variant* and offers **Set variant**.
  It works on a quote that is `Pending`, `Created from admin` or `Approved`, a
  shared one included: only the variant changes. The agreed price, the quantity,
  the status and the revision stay, and the customer is not asked to accept
  again. The change is audited as `quote_request.complete_line_variant` and
  appears in the History, which the customer sees too. A line whose variant can
  still be ordered answers `409 QUOTE_LINE_HAS_VARIANT`: another variant is a
  change of the offer and goes through *Modify*.
- **The customer** of a quote with such a line — one shared or accepted before
  this rule, or one whose variant was deleted since — reads that the seller has
  to complete the quote, and cannot order it until then
  (`409 QUOTE_AWAITING_SELLER`). When the last missing variant is set, they are
  told once, by e-mail (`quote_request_customer_variant_completed`), in the
  notification centre and by push. A basket already filled from the quote keeps its line without a
  variant; the customer orders from the quote again.
- **The validity date can move with the variant**, because the customer waited
  for the seller. The dialog shows the date and proposes a new one when it has
  passed or is less than a week away: the store's default validity, else 14 days
  from today. The operator confirms, changes or clears it. In the API it is the
  optional `expiresInDays` (1 to 3650, counted from now). The date only moves to
  a later one (`400 VALIDATION_FAILED` otherwise), a quote without a date gets
  none, and the customer does not accept again. It is in the audit entry, in the
  History and in the message. A quote left past its date still cannot be
  ordered, so nobody is told then. A quote that is already `Expired` answers
  `410 RFQ_EXPIRED`: the customer submits it again. A PDF sent earlier keeps the
  old date; send it again if the customer needs it.

Both detail replies carry `awaitingSeller` on the quote and `needsVariant` on
each line.

## Validity date

An operator can date an offer — *Valid for N days* when revising a request or
creating one on a customer's behalf (`expiresInDays`, a whole number from 0 to
3650, stored as `expiresAt`). **0 days means no deadline** on every write — on
a new quote, on an unshared one and on a revision of a shared one — and so does
`null`. A revision with 0 days removes the date, and the customer can still
accept the quote; to close an offer, cancel it. (Earlier releases read 0 days
on a revision as "expires now".) Leaving `expiresInDays` out is different: a
revision keeps the current date — the Modify tab's empty field on a shared
quote — and a new quote takes the store's default. On an unshared quote's
Modify tab, emptying the field sends `null` and removes its days.

- **On a quote an operator creates, the days count from the share**, not from
  the create. The unshared quote keeps the number of days, and the share writes
  the date: the moment of sharing plus those days. A quote prepared over a
  month still gives the customer its full period.
- **A new quote starts with the store's default**, the setting
  `quote_requests.default_validity_days` (see *Settings*). The *Create quote
  request* screen fills it in, and the operator may change or clear it for that
  quote. Changing the setting does not change quotes already created. Out of
  the box it is 0: no deadline.
- **On a revision of a shared quote**, or of a customer's request, the days
  count from the revision, as before.

Both parties are shown *expires &lt;date&gt;*, and the date is **the last moment
an order can be placed at the agreed prices**, not only the last moment the
basket can be prepared. Without a date the agreed prices have no deadline.

| When | After the date | Code |
| --- | --- | --- |
| The buyer accepts the offer (`accept-revision`) | Refused | `410 RFQ_EXPIRED` |
| The buyer converts the accepted quote into a basket (`convert-to-order`) | Refused | `410 QUOTE_VALIDITY_ENDED` |
| The order is placed from that basket | Refused | `410 QUOTE_VALIDITY_ENDED` |

**The basket is checked again at placement.** Each basket line filled by
`convert-to-order` remembers the quote its agreed price came from. When the
order is placed from that basket — at the storefront checkout or by any
other path that places the buyer's basket — every line still priced at
its agreement (still at the agreed quantity) is checked against that quote as
it is *now*. A basket converted on the last valid day therefore cannot be
ordered at the agreed prices the day after: a new quote must be issued. The
refusal changes nothing — the basket stays as the buyer left it, and the quote
stays `Approved`.

The refusal's `details.code` says why, and the buyer reads a sentence in their
language for each:

| `details.code` | Meaning |
| --- | --- |
| `lapsed` | The quote's validity date has passed. |
| `withdrawn` | The quote no longer applies: the seller re-opened it with a new revision, it was cancelled or expired, or it no longer exists. |
| `unavailable` | The Quote Requests module is switched off, so nothing can confirm the agreed prices. |

The storefront checkout asks the same question before the buyer presses
*Place order*: the order-total preview (`POST /api/v1/orders/preview-total`)
answers `quoteCommitmentRefusal` with one of the three values, or `null`, and
the checkout shows a notice and disables the button. For a lapsed or withdrawn
quote it leads to the buyer's quote requests, where they ask for a new quote.

What still places:

- **A line moved off its agreed quantity.** It is priced from the price list,
  like any basket line, so it consumes nothing the seller agreed and the
  quote's date does not bind it.
- **A basket with the quoted lines removed.** The buyer can always order the
  rest at current prices.
- **A second basket of the same quote after the first was ordered** (two
  colleagues who each converted it). The quote is then `Completed`; the second
  order names no quote, and while the validity date has not passed its lines
  keep the agreed prices.

## Reference price

Every quote line carries a **reference price**: what the request's customer
would pay for that product, variant and quantity on a normal order. It is
what the seller compares the customer's proposal with.

- **Net, per base unit.** The price is the net unit price of one base piece —
  the unit every line quantity is counted in — whatever packaging unit the
  customer chose. It is what the price books charge this customer for the
  line's product, variant and quantity — the base price, a catalogue price for
  everyone on the channel, the customer's organization or customer-group price,
  and a sale when it is lower (see the `price_lists` module's page) — in the
  request's currency when it names one, else in the channel's default currency.
- **Resolved on the server, for the request's owner, on the request's sales
  channel.** The owner is the customer account that raised the request and its
  organization — also when an organization administrator edits a colleague's
  draft. A price sent by a client is never used: an unknown key in the customer
  body is stripped.
- **Stored at request time.** It is captured on every customer write — the
  storefront form, a cart converted to a quote request, a draft edit, a
  resubmission, quick order, a shopping list and an order copied to a quote
  request — and kept for the life of the request; a seller's revision does not
  change it. A draft edit keeps the stored price of an unchanged line and
  resolves a changed or new line again. When no price can be resolved, the line
  stores none and the request is still accepted.
- **A cart is its own reference.** A request converted from a cart stores each
  cart line's unit price as that line's reference price. It does **not** record
  it as the customer's proposal: such lines carry no proposed price.

For developers: the stored reference is resolved through `price_lists`'
`buyerLinePricePort` (`BuyerLinePricePort.resolveForBuyer` in
`@endora-commerce/contracts`), which prices every line of a request in batches
through the same resolution as the cart; the port performs no authority check,
so this module passes the request's owner it has already authorised. The admin
screens' *current price* comes from `POST /api/v1/admin/price-books/resolve`,
gated by `price_lists:read`.

The admin detail shows, per line, the reference price, the customer's proposed
unit price, their difference as a signed amount and a percentage of the
reference (two decimals), and the agreed unit price. The Modify tab shows the
same beside the agreed-price input, with the live difference of the price being
entered. A line with no stored reference — raised before reference prices were
stored, added by the seller, or on a request an administrator created — shows
the customer's **current** price on the request's channel instead, labelled
*current price* rather than *price at request*. Where the difference cannot be
computed — no price, a reference in another currency than the line, or a
reference of `0` — the screen shows `—`. An empty agreed price is prefilled
with the same customer-specific price, not with the administrator's own
storefront price.

The reference price, the customer's proposal and the request's
`salesChannelId` are in the **admin** replies only; the customer's API does not
carry them.

Readers of `quoteRequestReadPort.listItems` — exports and connectors — find the
stored price in `referenceUnitPrice` and `referenceCurrency` (both `null` when
none is stored). A line converted from a cart has `desiredUnitPrice = null`;
read the cart price from `referenceUnitPrice`.

**Totals.** The reference price is never used as a fallback for a total. The
customer list's `totalAtCustomerPrice` is `null` — shown as `—` — unless
**every** line carries a proposal; a cart-converted request therefore has none
until it is priced. The admin list carries the same two totals, and its
customer-price total survives the seller's revisions, because a revision keeps
each line's proposal.

**The amount of a quote request** is one figure, computed by this module and
shown by the admin list, by a CRM opportunity's linked quote requests and by a
project's linked records alike. Each line counts at its quantity × its agreed
unit price, or — while it has none — the unit price the customer asked for.
Each line's value is rounded half up to two places, and the line values are
added. A line with neither price adds nothing. The amount is net of tax and in
the first line's currency. A revised line the customer left unpriced counts at
the proposal carried from the customer's last draft edit until the seller sets
an agreed price.

| The lines | Shown |
| --- | --- |
| every line has an agreed price | the amount |
| some lines have an agreed price | the amount, marked **Partially agreed** |
| no line has an agreed price, at least one has an asked price | the amount, marked **Not yet agreed** |
| no line has any price, or the request has no lines | `—` |

The admin list answers `amount` (`null` when no line has a price) and
`agreement` (`agreed`, `partial` or `none`) on each row. Other modules read
both through `quoteRequestReadPort.amountOf(id)`, which answers `{ amount,
currency, agreement }`, or `null` for a request the caller cannot see.

Each row of the admin list also answers `statusName`, the status's name in the
response language beside its `status` code, and other modules name a status
through `quoteRequestReadPort.statusName(status, language)` — the same wording
global search uses, so no module keeps a copy of it. (In place of *Created from
admin*, global search shows the sharing state, and the Admin UI list the state
described in [The admin list: status and origin](#admin-list-status-origin);
`statusName` stays the stored status's name.)

## History

`GET /api/v1/admin/quote-requests/:id/history` — and the History tab of the
admin detail — turns the request's stored events into readable entries, in
English and Polish:

- **One entry per decision.** Records that belong together are merged:
  the customer's acceptance and the approval, the customer's rejection and the
  cancellation, an administrator's note and the approval, and the system pairs
  written when a request is created, resubmitted or created on a customer's
  behalf.
- **Who did it.** Every entry names the person who acted, not the requester:
  an administrator by first and last name and role, a customer user by name and
  e-mail address, and *System* for an expiry or a completion by an order. An
  actor who can no longer be resolved is shown by the recorded role as an
  unknown user, and the rest of the history still renders. Names appear on the
  admin surface only; the customer's API exposes no more than before.
- **What changed.** A modification lists, against the previous revision: lines
  added (with quantity and agreed price) and removed, quantity, agreed price,
  the customer's proposed price, line note, header note and validity date, each
  as old → new. Lines are named by product and variant. Packaging-unit and
  custom-field changes are not listed. Changes to the line groups are listed
  too — *group added*, *group removed*, *group renamed* (from → to), a line
  *moved* from one group to another (*Ungrouped* standing for no group), and
  *order changed* when lines or groups were only reordered — see *Line groups*.
  A revision with no listed change reads *offer re-sent without changes*. A reason or note given with a cancellation,
  rejection or approval is shown.
- **Sharing.** A share is one entry, *Shared with the customer*, naming the
  administrator who shared, with the deliveries of the *quote prepared*
  notification under it. A change to an unshared quote's days is listed as
  *Validity after sharing*, old → new (*no deadline* for none). The customer's
  history of a quote an operator shared starts at that entry: what was done
  before it is shown on the admin surface only. See *Unshared quotes and
  sharing*.
- **Values not carried from a sales opportunity.** When a request created from
  a sales opportunity could not take some of the opportunity's custom-field
  values (see *Custom fields*), the history holds one entry by *System*,
  *Custom field values not carried from a sales opportunity*, naming the
  opportunity by its number and listing each skipped field — by the name of the
  opportunity's field, as it read when it was skipped — with the reason. It shows no value, and anybody who
  can open the request reads it. The entry is **admin-only**: the customer's view
  of the request never shows it. Values that were carried are not an entry of
  their own.
- **Who was told.** Under an entry that notified anybody, the deliveries are
  listed — recipient, channel and outcome; see *Notifications*. Admin-only,
  like the names.
- **Assignments.** Each assignment — one quote at a time, in bulk, or the assignee an integration
  names when a quote is submitted — is an entry, *Assignee changed*: who held the quote, who holds it
  now (*nobody* for no one) and who made the change, and *Part of a bulk change* when it was one of
  several quotes assigned together. It is read from the audit log, not stored as a quote event, so it
  does not count as activity for the expiry and the customer never sees it. Assignments made before
  this entry existed are shown too. An administrator who raises a quote on a customer's behalf, or
  approves, cancels or changes one, also becomes its assignee; that shows as the entry of that
  action, with no *Assignee changed* entry of its own.
- **Bounded.** The history reads the **most recent 100 events**. When older
  events exist, the reply carries `truncated: true` and the tab says that older
  entries are not shown. An assignment older than the oldest event shown is left out with them.

Requests raised before this history existed are described from the data
already stored; nothing is backfilled.

**The history, not the audit log, holds the values.** The platform audit log is
read by everybody holding `audit_log:read`, whichever organizations they may
see, so a request's audit entries carry names and structure only. A
cancellation records `hasReason`, never the reason. A grouping records each
group's line count, never its name. A PDF send records how many addresses it
went to, never the addresses. A preparation of the customer's basket records
the basket and its size, not the customer. A carry from a sales opportunity
names the carried fields as `changedCustomFields`, without their values. The
values stay on the request, its revisions and this history, which is read
under the request's own visibility.

## Assigning quotes in bulk {#bulk-assign}

`POST /api/v1/admin/quote-requests/bulk/assign` gives the ticked quotes of one page to one person.
It needs what a single assignment needs, `rfqs:handle`.

```json
{ "toAdminUserId": "…", "records": [{ "id": "…", "expectedAdminUserId": "… or null" }] }
```

`expectedAdminUserId` is the assignee the screen showed. The request takes 1 to 200 quotes, each
once. The recipient is checked first: one who is inactive, removed or without `rfqs:handle` is
refused with `422 RFQ_ASSIGNEE_NOT_ELIGIBLE`, and nothing is written. Otherwise each quote is decided
on its own, under its row lock, and one that cannot be moved never stops the others:

| Outcome | When |
| --- | --- |
| `moved` | The quote was held by the person shown, and now by the recipient. It also counts a quote you can no longer see once it moved. |
| `unchanged` | The recipient holds it already. Nothing is written. |
| `skipped`, `no_longer_held` | Somebody other than the person shown holds it, or it changed while the action ran. |
| `skipped`, `recipient_no_customer_access` | The recipient cannot reach the quote's organization. |
| `skipped`, `not_available` | A quote you cannot see, one that was deleted and an unknown id all get this one answer. |
| `skipped`, `could_not_change` | It failed for another reason; try again. |

The answer is `{ operationId, counts: { moved, unchanged, skipped }, records: [{ id, outcome, reason? }] }`
and carries nothing about a quote but the id the request named.

Each moved quote has the effects of a single assignment: one entry in its history and its audit
log, with the action's `operationId`, and the `rfq.assigned.v1` event, so a paired sales opportunity
follows its quote. The creator never changes. Instead of one bell entry per quote, the recipient
gets one entry with the count, linking to their own quotes, and each person replaced one entry with
the count and the recipient's name. The person who acted is told nothing, and nobody is told while
`admin_notifications` is off; the quotes move all the same.

`quoteRequestCommandPort.reassign` runs the same decision for one quote, for another module that
moves a quote on a person's behalf.

## When a customer account is anonymised {#when-a-customer-is-anonymised}

The anonymisation of a customer account also removes the customer's own texts from quote requests.
The request, its lines, prices, statuses and dates stay.

**Removed:**

- the note on a request and the notes on its lines, in every revision as well;
- the reason the customer gave when declining an offer, on the request and in its history;
- copies of those texts on requests made from the customer's: *Submit again* and quotes based on
  another one, also when a colleague or an administrator made them;
- a later text in the same place, the note on the request or the same line, that contains the whole
  of the customer's as words of its own, whoever wrote it. A text rewritten in other words stays, and
  a customer's text shorter than 5 characters goes only where it is the whole note;
- on requests whose contact is the customer, the e-mail addresses in the *PDF sent* entries of the
  history. An address an administrator typed goes too, because it cannot be told from the customer's.

**Kept:**

- what colleagues and administrators wrote, also on the same request: a text belongs to the person
  whose revision brought it in. A text on an old request that no revision explains counts as the
  contact's, unless an administrator created the request;
- line descriptions, separators and group names, which administrators write;
- that a PDF was sent, when, by whom and with what message.

A removed text reads as if none had been given. An edit form an administrator had open on such a
request is refused with `409 VERSION_CONFLICT`, so the text cannot be saved back.

**E-mails and PDF files already sent cannot be taken back.** A PDF downloaded or sent later is made
from the request as it is now, without the removed texts.

It happens when the account is anonymised. A daily pass does the same for accounts anonymised before
this existed, once for each account. This also happens while the module is switched off: the platform
then does it once a day; see *Personal data in a switched-off module* in the module lifecycle documentation. The audit log
records `quote_request.erase_customer_texts` on the account, with the number of requests, revisions
and history entries changed and none of the texts.

## Customer draft edits

A customer edits a `Pending` request with `PATCH /api/v1/quote-requests/:id`
as often as they like until a seller **revises** it. Once an administrator has
modified the request, the edit is refused with `409 RFQ_NOT_DRAFT` and the
customer resubmits instead. Edits by customers — an organization
administrator's edit of a colleague's draft included — never close the draft.

- An edit keeps each line's variant, line note and packaging unit as sent.
- The route accepts at most **30 edits per minute for one request**, counted
  per customer; more answer `429 RATE_LIMITED` with a `Retry-After` header. A
  request refused before it is authenticated is not counted.

A seller's revision (`PATCH /api/v1/admin/quote-requests/:id`) keeps each
surviving line's variant, line note, packaging unit, customer proposal and
stored reference price, unless the seller changed them. The stored reference
price stays even when the seller changes the line's quantity: a seller's
revision never resolves it again. A line the seller adds carries the variant
and note chosen and no packaging unit.

## Line groups

An operator can sort a quote's lines into **named groups** — *Ground floor*,
*First floor*, *Options* — so that a long offer reads the way the customer
thinks about the job. Groups are **presentation only**: they change no price,
discount, quantity or total, and a grouped quote totals exactly what the same
lines total ungrouped.

**Where.** The **Modify** tab of a quote and the **Create quote request**
screen, while the quote's lines can be edited — *Created from admin* and
*Pending*. In every other state the grouping is shown read-only, and a write
that sends one is refused like any other line edit (`409 RFQ_NOT_QUOTED`). No
new permission is involved: grouping needs `rfqs:handle` and the quote's
organisation in the representative's reach, as editing its lines does.

**What an operator can do.**

- **Add group** creates a group and puts the focus in its name. A name is
  trimmed and holds 1 to 120 characters; two groups may share a name. A quote
  holds at most **50** groups — *Add group* is then disabled and says so. An
  empty name reads *Enter a group name.* and blocks the save.
- **Rename** a group in its name field; **delete** it with its delete button.
  Deleting a group never deletes a line: its lines move to the **Ungrouped**
  section, in their order.
- **Move a line** to another group, or to a chosen place in its own, by
  dragging its handle, from the keyboard — focus the handle, press Space or
  Enter, move with the arrow keys (past a group's last line the line enters the
  next section), Space or Enter to drop, Escape to cancel — or with the line's
  **Move to group** menu, which needs no dragging. Every move is announced to
  screen readers.
- **Reorder groups** by dragging, from the keyboard, or with the *Move group
  up* / *Move group down* buttons. **Ungrouped** is always last and cannot be
  moved, renamed or deleted.
- A product added with a group's own **Add product** joins that group; any
  other added line joins *Ungrouped*.
- A group emptied of its lines **stays** until it is deleted, shown as an empty
  drop area (*Drag lines here or use Move to group.*). Empty groups are never
  shown to the customer, printed or carried to an order.
- **One product on several lines.** The same product may sit on several lines —
  in different groups, or twice in one: *5 pieces in Hall A, 3 in Hall B*. On
  the *Modify* tab, **Split line** (the button beside *Move to group*, on a line
  of quantity 2 or more) asks for the quantity to move to a new line (from 1 to
  the line's quantity minus 1) and the new line's group — the line's own by
  default — and adds a line of the same product, variant, packaging unit, agreed
  price and customer's proposal, reducing the original. On *Create quote
  request* a product already on the request can simply be added again.

**Summaries.** Every section shows its item count and its net, VAT and gross,
by the same rule the quote's own totals use, and its discount against the list
price where the screen shows list prices. They are recomputed as lines are
edited and moved. The create screen shows no VAT, so its sections show the
item count and the net.

**Which VAT rate.** A quote stores net prices and no VAT rate. Until it becomes
an order, each line shows the rate an order placed now would be charged for its
product by the tax rules, which can differ between product types. The VAT status and the country are
those of the payer the quote shows: its VAT status, and the country of the address the quote prints
for it, else its registered country. Where the buyer pays, or the quote shows no payer, they are the
buyer's VAT status and registered country. A customer's request shows no payer before the first
response, so until then its VAT is the buyer's, for the administrator too. A line added while editing has a
rate once the change is saved; until then its section shows the net only. Once it became an order, it shows
the rates stored on that order's lines, also when the VAT status or a tax rule
changes later: in the buyer's and the administrator's detail and list replies
and in the PDF. The order's own VAT follows the billing address chosen at the checkout, and its payer,
which the customer page, the admin detail and the built-in PDF layout say under
the totals. Where the lines have several rates, the detail prints a VAT
row per rate. When the whole order has one rate, that rate is also shown for a
product the order no longer holds. Where the rates cannot be read — the order's
lines are gone, a product of the quote is not in an order with several rates, or
the orders module is off — the quote shows its net amounts and no VAT. In the API, `taxRateStatus` says which it is: `single`
(`taxRate` holds for every line), `mixed` (`taxRate` is `0`, each line carries
its own) or `unknown` (every rate is `0` and none is one).

**Saving.** The grouping is saved by the button that saves the lines — **Save
revision** or **Create** — in the same write, under the same concurrency check,
and recorded in that write's audit entry (`quote_request.modify` or
`quote_request.create_on_behalf`, with each group's line count before and
after; the names are in the revisions, not the audit log). **A save that changes only the grouping is a revision like
any other**: the customer is notified and asked to accept it. The **History**
tab lists the grouping changes of each revision (see *History*).

**What the customer sees.** The storefront quote shows each group that holds a
line as a headed section, in order, with its lines and its summary, then the
lines without a group under **Other items**; a quote with no group looks
exactly as before. The customer cannot create, rename, delete or reorder a
group, and no customer request accepts a grouping. The comparison with the last
revision the customer saw says, in one entry, that *the arrangement of the
lines changed*, and names nothing else. Each line is compared with its own: for
a product on several lines, an entry names the group of the line it is about —
*Bolt (Hall B): quantity 3 → 2* — and the admin *History* does the same. Accepting and rejecting a revision work
as before: the grouping is never a reason to refuse an acceptance.

**What keeps a line's group.** A customer's own draft edit keeps every line it
keeps in its group. An API client that saves a quote's lines without sending
`groups` keeps every line it keeps in its group and puts new lines in
*Ungrouped*. Where a line carries no id, it is matched to a stored line of the
same product by its group first, then by its quantity, then by position — so
removing one of two lines of a product keeps the other in its group. A **resubmission** starts ungrouped: it is a new request, re-priced,
for the representative to group again. **Convert to order** fills the basket
in the quote's order, and the order placed from it keeps the groups — see the
Orders module's page, and [Consolidating lines of one product](#consolidating-lines) for where a
merged line goes.

**The PDF** prints the groups — see *Quote PDF*.

**API.** `PATCH /api/v1/admin/quote-requests/:id` and
`POST /api/v1/admin/quote-requests` accept an optional `groups` list — the
whole grouping, in display order, each `{ key, id?, name }` (`id` keeps an
existing group, a group without one is created, a stored group left out is
deleted) — and per line an optional `groupKey` (`null` = ungrouped); lines are
sent in display order. `groups` without `items` answers `400`; an `id` that is
not a group of this quote answers `422 VALIDATION_FAILED`. A new line split off
a stored one carries `splitFromId` (the stored line's id): it then keeps that
line's packaging unit, customer's proposal, note and reference price; a
`splitFromId` that names no line of this quote is ignored. Every reply carries
`itemGroups` (`{ id, name, position }`) and, per line, `groupId` and
`position`, with lines in display order — the admin reply lists empty groups
too, the customer reply only the groups that hold a line. The published read
port `quoteRequestReadPort.listItems` answers each line's `group` and
`position`, in display order.

## Line descriptions and separators {#line-descriptions-and-separators}

A representative can give a quote line a **description** — the line's specification for the
customer, separate from the customer's own line note — and place **separators** among the
lines: titled bands such as *Ground floor* or *Option B* that split a long quote without being
a line themselves. A separator has no price, quantity or total, so no total, discount or
share check ever counts it. Until the admin editing screens ship, both are set through the
admin API — create on behalf (`POST /api/v1/admin/quote-requests`) or modify
(`PATCH /api/v1/admin/quote-requests/:id`), see *API* below.

- **Description.** Plain text, trimmed, up to 2 000 characters; an empty one is none. A line
  split off another (`splitFromId`) copies its description unless the body sends one. A line
  the body sends without the key keeps the stored description.
- **Separator.** A title of 1 to 120 characters (trimmed), placed before the `lineIndex`-th line
  of its group's section (`groupKey`, `null` for the ungrouped lines), or after the section's
  last line when `lineIndex` equals the section's line count. A quote holds at most **100**.
  Deleting a group moves its separators to the end of the ungrouped lines.

**Saving.** Both are saved with the lines, in the same write as the grouping, and a save that
changes only them is a revision like any other. The audit entry records how many separators
and described lines there were before and after (`separatorCount`, `lineDescriptionCount`),
never their text; the revisions and the *History* tab name each change — *description
changed* (old → new), *separator added*, *removed*, *renamed* and *moved to another group*,
and a reorder as *order changed*.

**What the customer sees.** The storefront quote shows each description under its line, after
the customer's note, labelled *Seller's note*, and each separator as a band at its place, in a
grouped or a flat quote. A separator in a group that holds no line is hidden together with
that group. Neither is editable by the customer: a customer request carrying
`lineDescription` or `separators` stores nothing, and a customer's own draft edit keeps each
line's description and re-anchors the separators to the lines it keeps. **The PDF** prints
both — see *Quote PDF*. Converting to an order copies neither.

**API.** `POST /api/v1/admin/quote-requests` and `PATCH /api/v1/admin/quote-requests/:id`
accept per line an optional `lineDescription` (`null` clears it) and an optional `separators`
list — the whole set, each `{ id?, title, groupKey, lineIndex }` (`id` keeps a stored
separator, one without is created, a stored one left out is deleted). Without `separators`
the stored ones are kept and follow their lines. In a patch without `groups`, a separator's
`groupKey` may name a stored group by its id, while a line's `groupKey` must name a group the
body declares in `groups`. `separators` without `items` answers `400`;
so does a `lineIndex` past its section, a `groupKey` naming no group, and an `id` that is not a
separator of this quote — each at its own `separators.<i>.<key>` path. Every reply carries per
line `lineDescription` and the top-level `separators` (`{ id, title, groupId, lineIndex,
ordinal }`); the customer reply leaves out the separators of a group with no line.

## Line catalogue {#line-catalogue}

What identifies a quote line for the representative — its **product code** (the variant's, else
the product's), a **thumbnail** (the product's primary image: the gallery's thumbnail, else its
base image, else its first image), the **attribute cells** chosen in
`quote_requests.line_attribute_columns` and the line's **kind** (its option of the
`quote_requests.kind_attribute` attribute) — is read live from the catalogue, never stored on
the quote. Two admin routes answer it; **no admin screen uses them yet**.

- `GET /api/v1/admin/quote-requests/:id/line-catalog` (`rfqs:read` or `rfqs:handle`) — the saved quote's lines.
  The quote is loaded with the same reach rule as its detail, so a quote outside the
  administrator's reach answers `404`, as an unknown one does. No catalogue permission is needed:
  every administrator who may open the quote sees what identifies its lines.
- `POST /api/v1/admin/quote-requests/line-catalog` (`rfqs:handle` **and** `catalog:read`) — lines
  not saved yet: `{ salesChannelId?, lines: [{ productId, variantId }] }`, 1 to 200 lines,
  `variantId` `null` for a product without a variant; an unknown key answers `400`. The
  permissions are checked before the body, so an invalid body without `catalog:read` answers
  `403`.

Both answer `{ columns, kind, entries }`. `columns` are the configured attributes that still
exist, in the chosen order, with their labels in the admin's language. `kind` is the kind
attribute with its options, or `null` when none is chosen, it was deleted, or it is no longer
single-select. `entries` is keyed `<productId>:<variantId or ->` (ids in lower case) and holds
per line `exists`, `sku`, `thumbnailUrl`, `values` (per column, the value as text in the
admin's language: options by label, several values joined with `, `, yes/no; `null` for none)
and `kindValue` (`null` when the line's product has no current option of the kind attribute).
The thumbnail is resolved in the quote's sales channel (`GET`), or the body's `salesChannelId`
(`POST`), else the default channel.

**Visibility.** With *Product visibility rules* on, both routes answer only what the requesting
administrator may see: a line the administrator could not add to a quote — a product outside
their visibility category, a variant outside it even when the product is visible through
another variant, and every line for a role with no category — answers the **neutral entry**
`{ exists: false, sku: null, thumbnailUrl: null, values: {}, kindValue: null }`, exactly as an
unknown, deleted or archived product does, so the reply never tells them apart. `columns` and
`kind` are not narrowed. With the module off nothing is narrowed; while it is on and its rules
cannot be read, both routes answer `5xx` rather than an unfiltered reply.

**How many lines.** The `POST` takes at most 200 lines. The `GET` answers every line the quote
holds — at most 1,000 through any write route — and reads the catalogue once per request whatever
the number of lines.

## Accessory suggestions {#accessory-suggestions}

A product's **accessories** are curated in the catalogue (the *Accessories* list on the product
editor's links tab; the Catalog module's *Product links* page). They are admin data: customers
never see them. For the products a representative puts on a quote, the admin API answers their
accessories through one route; **no admin screen uses it yet**.

- `POST /api/v1/admin/quote-requests/accessory-suggestions` (`rfqs:handle` **and** `catalog:read`)
  with `{ productIds }`, 1 to 200 product ids; an unknown key answers `400`. The permissions are
  checked before the body, so an invalid body without `catalog:read` answers `403`.
- It answers `{ suggestions: [{ product: { id, sku, name, slug }, suggestedBy }] }`: each
  accessory once, with the requested products that link to it (`suggestedBy`, in request order),
  ordered by the first suggesting product's place in `productIds` and then by the accessory's
  position in that product's list. An empty list means there is nothing to suggest.
- Inactive, archived and deleted accessories are left out. Only the requested products' own
  accessories are listed: an accessory's accessories are not (one level).
- Nothing is written or audited; the representative decides what to add.

**Visibility.** With *Product visibility rules* on, a requested product the administrator could
not add to a quote suggests nothing and never appears in `suggestedBy`, and an accessory they
could not add is left out — the same check as the line catalogue. With the module off nothing is
narrowed; while it is on and its rules cannot be read, the route answers `5xx`.

## Order minimums and packaging units

Quote requests apply the catalogue's minimum order quantities — the product's
minimum in pieces and each packaging unit's minimum in units, counted over every
line of the product in the request (the Catalog module's page defines both).
**The rule follows who is writing, not the route.**

**Packaging units are named by id.** A customer's line (create, draft edit,
cart → quote request) may carry `packagingUnitId`. It must be a current unit of
the line's product; the server stores that unit's catalogue name and base
quantity and ignores any name or base quantity the line also sent. A line that
sends a packaging name and base quantity without an id is accepted only when
both match one of the product's units. Anything else is refused whole with
`422 PACKAGING_UNIT_MISMATCH`, nothing written; `details.lines[]` gives each
failing line's `index` and a `reason`. Every failure of an id — unknown,
deleted, or another product's unit — has the same reason, `unknown_unit`, so
the answer reveals nothing about other products; a name has `name_unknown` or
`base_quantity_mismatch`. This also refuses a draft edit that sends back a
line whose stored packaging label no longer matches a catalogue unit.
`packagingUnitId` is returned on the admin and the customer read, and an
administrator's revision keeps it on the lines it keeps.

**A customer's write is refused below a minimum.** Create
(`POST /api/v1/quote-requests` — directly, from the cart, from quick order,
from a shopping list or by cloning one of their orders), draft edit
(`PATCH /api/v1/quote-requests/:id`) and resubmit
(`POST /api/v1/quote-requests/:id/resubmit`) answer
`422 PRODUCT_BELOW_MINIMUM_QUANTITY` or
`422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` with `details.lines[]` for every
offending line, and write nothing; the sentence and the product names are in
the language the response is answered in (the request's `Accept-Language`,
q-weights honoured, otherwise the channel's default language). The order of
checks: a product the customer
may not see or the channel does not publish is refused as unknown first, so
nothing about it is disclosed; then packaging, then minimums — all before any
reference price is resolved.

- **Draft edit.** A line the customer left unchanged — same product, variant,
  packaging and quantity as a stored line — is not refused, even below its
  minimum; its pieces still count toward the product's total when another line
  of that product is checked. A line names its packaging unit by the unit's id,
  so a unit renamed in the catalogue since the line was stored is still the
  same unit, and the line stays unchanged (and keeps its stored reference
  price).
- **Resubmit** is judged as a new request, with no exemption, in pieces (it
  carries no packaging). A request whose product no longer exists is refused
  with `404`.
- **Accepting or rejecting a revision** is never refused for minimums.

**An administrator's write is never refused for a minimum.** Create on behalf,
**Modify** (including negotiated quantities), cloning an order to a quote
request from the admin and the admin's quick-order build to a quote request
write below-minimum lines. The admin read (`GET /api/v1/admin/quote-requests/:id`)
gives each such line a `minimumWarning` (`{ kind, minimum, packagingUnitName? }`),
judged over the request's current lines, and the quote request screen shows it
as a *Below minimum* badge on the line, on **Overview** and in **Modify**. The
warning informs and blocks nothing; it never reaches the customer's read.
The admin's clone-to-quote and quick-order build still validate packaging.

**Ordering the accepted quote keeps its quantities.**
`convert-to-order` fills the basket at the agreed quantities without checking
minimums; in the basket each line seeded from the quote is exempt while its
quantity equals the quote's, and checkout honours that only while this request
is still valid (the Carts and Orders modules' pages). With this module switched
off nothing can vouch for the quote, so such a basket loses its exemptions at
checkout.

Migration `20261018T122118_quote_requests_item_packaging_unit_id.ts` adds
`quote_request_items.packaging_unit_id` (nullable, no foreign key — the unit's
name and base quantity stay snapshotted on the line).

## Price negotiation lock

An administrator can decide whether a customer may **propose prices** on a
quote request:

- **On the organization** (`/organizations/:id`) — *Members may propose
  prices*: allowed (the default) or not allowed, for every customer account of
  the organization.
- **On the customer account** (`/customers/:id`) — an override: *as
  organization* (the default), *allowed* or *not allowed*. The screen shows the
  resulting value and whether it comes from the override or the organization.

The effective value of an account is its override if set, else its
organization's value, else *allowed*. There is no platform-wide or
per-channel default: the value applies on every sales channel, and two members
of one organization can differ.

**What a locked customer meets.**

- The storefront draft hides the proposed-price input and shows the catalogue
  unit price, read-only, where it is known, with a note that sales will price
  the request. Prices the customer typed before stay in the browser's draft but
  are never sent. The storefront learns the value from
  `GET /api/v1/quote-requests/price-negotiation`, which answers the signed-in
  customer's effective value and nothing else; if that read fails, the page
  shows the input — the display fails open.
- **The API is the guarantee.** A customer create or draft edit whose lines
  carry a proposed price — `0` included — is refused with
  `422 RFQ_PRICE_PROPOSAL_NOT_ALLOWED`, translated, and nothing is written.
  The lock is decided in the same request that writes the quote request and
  never fails open: if the owner's value cannot be read, a request carrying a
  proposal fails and writes nothing, while one without a proposal does not
  need the lock and goes through.
- Converting a cart and resubmitting keep working: they carry no proposal.

**The lock binds the request's owner, not the acting user.** On create and
resubmit the owner is the acting customer; on a draft edit by an organization
administrator it is the colleague who owns the draft. A locked organization
administrator may therefore propose prices on an unlocked colleague's draft,
and an allowed one may not on a locked colleague's.

The lock does not touch the seller's side — admin create, modify, approve and
the agreed price — and does not alter proposals already stored. It is read for
every request, uncached, so a change applies to the next request.

**Who sees and changes it.** Both controls are panels on the organization and
customer screens, shown to roles with `customers:read`; changing a value needs
`customers:manage`, and the panel's control is disabled without it. The panels
have no save of their own: choosing a value stages it, and the screen's one Save writes it, after
the organization's or the customer's own changes. Leaving the page with it unsaved asks first. On
the customer screen the "Effective: …" line is hidden while a change is unsaved, because it describes
the stored value. A role that
holds `customers:manage` but **not** `customers:read` sees no panel. A sales
representative reaches only the organizations they may see; any other id
answers `404`. An organization with no assigned sales representative is visible
to every representative (see *Visibility model*), so any representative may
change its lock — and, since issue #305, its customer accounts' overrides too:
the accounts are reached by the same rule as their organization. Every change is an audited write that records the
administrator, the organization or account and the old and new value.

**Switched off.** While this module is off, the panels, the four admin routes,
the storefront read and the enforcement are gone; the stored values are kept
and apply again once the module is switched back on.

## Read-only access {#read-only-access}

Two permission codes open quote requests in the Admin UI:

- **View quote requests** (`rfqs:read`) — the quote request list, a quote request's page, its
  history, the pending-quotes tile on the dashboard and quote requests in the global search. A role
  holding it alone sees every quote request its organization visibility allows, and every write
  control on those pages is hidden or disabled: no **New quote request**, no saving or deleting a
  saved view (the shared views can be chosen and applied), no Approve, Share, Prepare basket, Cancel, Modify, PDF export or send, no changing the parties, the
  base quote or the custom-field values, and no new deadline for a lapsed quote. The role editor
  suggests `price_lists:read` and `customers:read` beside it: the quote request page reads current
  prices with the first and the list filters read customers with the second. Without them those
  parts stay empty; the rest works.
- **Handle quote requests** (`rfqs:handle`) — everything above, plus every action that changes a
  quote request, the **New quote request** screen and the quote PDF. A role holding it needs no
  `rfqs:read`.

The command palette's **Open RFQ inbox** entry is offered to a role holding `rfqs:read` or
`rfqs:handle`, as the sidebar entry and the global search are.

`platform_admin` holds both. **Existing roles made by an operator do not get `rfqs:read`
automatically**: a read-only role made before this code existed still cannot open quote requests,
and opening one by a direct link says that the role lacks the permission, naming each one that
opens the screen, **View quote requests** among them. To give such a role read access, open
**Access → Roles**, edit the role and tick **View quote requests**.

On the API, every admin `GET` route of this module accepts either code, except four that stay on
`rfqs:handle`: `GET /api/v1/admin/quote-requests/:id/pdf`, which hands out the quote as a file and
remembers the template it was asked for, and the three that serve only the **New quote request**
screen — `GET /api/v1/admin/quote-requests/create-defaults`, `…/party-candidates` and
`…/branch-search`. Every route that changes something stays on
`rfqs:handle`. A route that also names another module's code (`catalog:read` on the line catalogue
for unsaved lines and on accessory suggestions) still needs that code.

## Visibility model

A sales representative is a platform administrator with the
`sales_representative` role. The
`SalesRepAssignmentService.canSeeOrganization(adminUserId, organizationId)`
predicate centralises the visibility rule:

1. Any role other than `sales_representative` (`platform_admin`, or a custom
   role holding `rfqs:read` or `rfqs:handle`) → sees every organization (issue #957).
2. A `sales_representative` sees an organization iff a row in
   `organization_sales_rep_assignments` ties them together, OR the
   organization has zero rows in that table (the "unassigned-org
   fallback" — visible to every sales rep). With `organizations:rollup`
   the nearest ancestor-or-self carrying any row decides instead.

It is the one rule on every surface (issue #305): the tenant filter every
admin quote-request read runs under is that rule — every organization except
those governed by another representative — so the list, the detail, the
history and the global search all agree, and an unassigned organization's
requests are listed and readable by every representative.

A sales representative who names a quote request of an organization they may
not see gets the same `404` as for an id that does not exist, on every admin
quote-request route — the detail, the history and every action. (Earlier releases answered
`403` on some of those routes, which told the caller the request existed.)

### Who sees a quote request {#who-sees-a-quote-request}

The setting *Who sees a quote request* (`quote_requests.visibility`) adds a second condition for
administrators:

- **Every administrator** (`everyone`, the default) — nothing changes: the rule above is the whole
  rule.
- **Only their own** (`own`) — an administrator sees a quote request only when they created it, it
  is assigned to them, or they are assigned to its organization.

The permission *See every quote request regardless of visibility* (`rfqs:see_all`) lifts the
setting for a role; `platform_admin` holds it. Neither it nor the setting ever widens a sales
representative's organizations.

A hidden quote request answers as one that does not exist: `404` on the detail, the history, the
PDF and every action, and absent from the list and its totals, the global search, the customer's
quote requests in the Admin UI and the open counts. Other modules read through
`quoteRequestReadPort`, which applies the same rule to the administrator who asks: a Project, an
Opportunity or a mention shows the linked quote request as unavailable. The computed value of an
Opportunity still counts it, because that figure is the same for everybody. Customers, background
jobs and API keys are not affected.

While Opportunities follow quotes, an Opportunity whose quote request is hidden shows neither its
number nor a link to it, and the link to a hidden quote request cannot be changed or removed. What
the Opportunity itself stores stays readable to everyone who reads the Opportunity: its value, its
custom fields, and an automatic title, which contains the quote request's number.

Before you choose **Only their own**, give `rfqs:see_all` to the role that looks after new requests.
A request a customer sends from an organization no administrator is assigned to is otherwise seen,
and announced, only to platform administrators. An administrator who assigns a quote request to
somebody else may no longer see it afterwards.

An administrator who impersonates a customer sees what that customer sees, so also shared quote
requests the setting hides from them. Do not give `customers:impersonate` to a role that should see
only its own quote requests.

### What members of an organization see

A member holding their organization's *Administrator* role sees every Quote
Request in the organization, not just their own — on the list, the detail and
every action that names one. Every other member sees only their own; a
colleague's answers `404`. The rule reads the role the member holds, never the
legacy `role` column, and no organization permission widens it: a custom role
granting every code still sees only its own requests. (When internal approval
of quote requests ships, this visibility moves to a permission of its own.)

`RfqCustomerPort.listForCustomer` — what `customers` reads for a buyer's own
list and for one customer's list in the Admin UI — always answers the requests
that account itself raised, whatever role it holds, and never an unshared
quote.

### Current and closed quotes {#customer-sections}

The storefront's quote list has two sections, each with its own address and its number of quotes:
*Current* at `/quote-requests`, where the list opens, and *Closed* at `/quote-requests/closed`.
*Closed* holds every *Canceled*, *Expired* and *Superseded* quote the customer may see, closed
before or after the upgrade; every other status, *Completed* included, is current. Who may open a
closed quote and submit it again does not change, and every link to one keeps working.

`GET /api/v1/quote-requests?section=current` or `?section=closed` answers that section's quotes in
the list's order, plus `counts: { current, closed }`, counted under the same rule as the rows. Without
`section` the answer is the same as before: every visible quote, closed ones included, no `counts`.
Any other value is `400 VALIDATION_FAILED`.

**Upgrade.** The storefront's quote list gains the *Closed* section on upgrade, and quotes closed
earlier move there at once. Nothing to run.

## Organization permissions

`quote_requests` declares one organization permission — a code an
Organization's administrator grants to a role on the storefront role screens
(see the `organizations` module):

| Code | Label | Member role holds it by default | Gates |
| --- | --- | --- | --- |
| `quote_requests.create` | Create quote requests | yes | `POST /api/v1/quote-requests` and `POST /api/v1/quote-requests/:id/resubmit`; the modules that create a quote request for the buyer — from a cart, a shopping list, a quick-order build — check it too |

`POST /api/v1/quote-requests/:id/convert-to-order` fills the buyer's basket, so
it is gated by the `carts` module's `carts.create` instead.

A member whose role lacks the code is refused `403
ORGANIZATION_PERMISSION_REQUIRED`, naming the permission, before the body is
validated or the quote request is looked up. An anonymous visitor still gets
`401`. While `quote_requests` is switched off, its code leaves the permission
catalogue and every member's effective permissions; a role's stored grant is
kept, and is effective again when the module is switched back on.

On the storefront a member without `quote_requests.create` is offered no
add-to-quote button on the product page or the product cards and no *Convert to quote
request* on the cart. The quote-request draft stays reviewable, but its submit
button is disabled with the reason beside it: *"Your role does not allow
sending quote requests."* On a quote request's page, resubmitting is offered
only with `quote_requests.create`, and placing the order from an approved
request only with `carts.create`.

## Custom fields

Quote requests take custom fields, defined on **Custom fields**. They follow this module: while
`quote_requests` is switched off its fields are not listed there, cannot be created or edited and
are not offered by the definitions API; the fields, their options and the stored values are kept
and come back unchanged when the module is switched on again.

**On the Create quote request screen** an operator holding `custom_fields:read` fills the request's
custom fields, sent as `customFieldValues` on `POST /api/v1/admin/quote-requests`. They are checked
with the administrator's rules before the request is numbered or anything is written, and every
`required` quote-request field is enforced even when the request sends no values; a refusal is
`422 CUSTOM_FIELD_VALUE_INVALID` (`details` entries `{ path, issue }`), shown at the field it names,
and nothing is created. The `quote_request.create_on_behalf` audit entry names the stored keys
(`changedCustomFields`), never their values. A buyer's own submission is unchanged.

### Values carried into and out of a request

A quote request field can carry its value on, and an opportunity field can carry its value into a
quote request — set per field with **Carry value to …** on **Custom fields**, whose page has the
rules (same key, compatible type and options, the audience rule). Only an empty field is filled,
and only once:

- **Into the order** placed from an accepted request, at placement — see the Orders module's page.
- **Into a sales opportunity** the CRM module opens for the request, or that an order placed from
  the request joins — see the CRM module's page.
- **From a sales opportunity**, into a request an administrator creates with **Create quote
  request** on the opportunity's *Links* tab. The values arrive once the CRM module has linked the
  request to the opportunity, in a change attributed to the **system** (`quote_request.custom_fields.carry`
  in the audit log); the request's creation stays attributed to the administrator. A value that
  cannot be carried is skipped and named in the request's *History* (see *History*), and the
  request is created all the same. A request linked to an opportunity by hand receives nothing, and
  neither does a request a customer cloned from an order.

  **The version moves right after the create.** A carry that fills a field is a change to the
  request like any other and raises its `version`, and it runs just after the create request has
  answered. A client that edits the new request with the version the create response returned is
  therefore refused with `409 VERSION_CONFLICT` once values have been carried: read the request
  again and send the version it reports now. A carry that fills nothing leaves the version alone.
  The carry holds the request's row while it reads and writes it, so it never overwrites an
  administrator's edit made at the same moment.

While this module is switched off nothing is carried into or out of a quote request, and nothing is
replayed when it returns. For integrators: the stored event is of type
`custom-field-carry-skipped`; on `GET /api/v1/admin/quote-requests/:id/history` it is an entry of
`kind` `custom_field_carry_skipped` whose `customFieldCarry` holds `source` (`entityType:
"opportunity"`, `recordId`, `reference`) and `skipped` (`key`, `reason`, `label`).

### Custom-field filters on the list

A quote request field whose **Use as list filter** option is on is offered as a filter on the
quote request list, labelled in your language: the text it contains, a number or date range, yes
or no, or one or more options. A request without a value for the field never matches. The filter
is applied by the server, so it narrows the whole list — the total and every page — not only the
requests already loaded; status, search, sorting and paging keep working beside it. Each filter is
shown as a removable chip, is kept in the page address and in saved views, and returns the list to
its first page when it changes.

If the address names a filter that is no longer available, the list says so by the field's name
and offers **Remove this filter**. A saved view holding such a filter drops it on load, with a
notice naming it. API callers send the filters as `customFieldFilters` on
`GET /api/v1/admin/quote-requests` and read the offered fields from
`GET /api/v1/admin/quote-requests/custom-field-filters` (`rfqs:read` or `rfqs:handle`). An inverted range (`min` above `max`, `from` after `to`) or an operator that does not apply to the field's type answers `400` `VALIDATION_FAILED`.

## Saved views

A saved view is a named setup of the quote request list — its filters, sort and
columns — that an admin can apply again with one selection.

### Using saved views

The quote request list's toolbar carries a **Saved views** selector, whose
first entry is **— Select a view —**, and two buttons beside it: **Save view**
and **Delete view**.

- **What a view remembers.** Seven things: the **Visibility** scope, the
  organization, the status selection, the search text, the custom-field
  filters, the sort and the visible columns. Choosing a view replaces all seven
  with the view's values, discards anything you had changed and not saved, and
  goes back to the first page. A status or column the list no longer knows is
  dropped; a custom-field filter that is no longer available is dropped with a
  notice naming it; a view with no columns shows the default ones; a view with
  no usable scope opens on your own default scope.
- **A view never widens what you can see.** It stores filter values, never
  results. After you load a view, the list is read with *your* permissions and
  *your* organizations, whoever saved it. *My organizations* means the
  organizations assigned to you, the admin loading the view — not to the one
  who saved it — together with the quotes you raised yourself, or are
  assigned to, for any other organization, and *All* still shows only what you are allowed to see. The
  organization is stored as an id: if it is outside your reach, its name is not
  shown and the list is simply empty.
- **Saving.** **Save view** opens one dialog with a **Name** field and a
  **Share with every admin who can open this list** checkbox. The checkbox
  starts unchecked, so a new view is private unless you tick it. The name is
  required, leading and trailing spaces are removed, and it can be at most 160
  characters long. Problems are shown on the field and nothing is sent until
  they are fixed; a refusal from the server is shown inside the dialog, which
  stays open with what you typed.
- **Private or shared.** A private view is listed only for you. A shared view
  is listed for every admin who can open the quote request list, with
  **(shared)** after its name. The selector does not show who saved a shared
  view.
- **One name per admin.** You cannot hold two views on this list whose names
  differ only in letter case or in surrounding spaces. The dialog answers
  **You already have a view with this name.** before sending anything, and the
  server refuses the name as well. Accented letters are different letters:
  *Łódź* and *Lodz* are two names. Names other admins use, and names
  used on other lists, do not count.
- **Deleting.** **Delete view** is enabled only when the selected view is one
  you may delete. It asks for confirmation and names the view —
  **Delete the view “…”?** — and for a shared view adds that it will disappear
  for every admin who can open this list. Nothing is deleted until you press
  **Delete**.
- **Who may delete or change a shared view.** Its owner, or **any admin whose
  role is not `sales_representative`** — not only the `platform_admin` role: a
  custom role counts as well. **Such a deletion or change leaves no audit
  trail**: saved views are not written to the audit log. Decide which roles you
  grant with that in mind before your team relies on shared views. A sales
  representative can delete only their own views, and nobody can see or delete
  another admin's private view.
- **Two meanings of "platform admin" on this list.** The rule above is not the
  one the list's default scope applies: that still keys on the literal
  `platform_admin` role. So an admin with a custom role may delete a colleague's
  shared view, and sees every organization's requests (*Visibility model*), yet
  opens the list on *My organizations*.
- **Only save, load and delete.** The Admin UI does not rename a view, change
  whether it is shared, or overwrite it with the current setup; save a new view
  and delete the old one instead. There is no limit on the number of views.
- **When quote requests are switched off,** the saved views go with the rest of
  the module but are not deleted. Switch the module back on and every view is
  there as it was.

### Saved views API

| Method and path | Answers |
| --- | --- |
| `GET /api/v1/admin/quote-requests/list-views` | `200` — the caller's own views plus every shared view, ordered by name |
| `POST /api/v1/admin/quote-requests/list-views` | `201` — the created view |
| `PATCH /api/v1/admin/quote-requests/list-views/:id` | `200` — the modified view; any of `name`, `shared`, `filters`, `sort`, `visibleColumns`. The Admin UI does not call it. A body that changes nothing — empty, or every value as stored — writes nothing, logs nothing and answers the current view |
| `DELETE /api/v1/admin/quote-requests/list-views/:id` | `200` — `{ data: { deleted: <id> } }` |

- **Gate.** The three routes that change a view are gated by `rfqs:handle`; the `GET` accepts
  `rfqs:read` as well, like the list. A role holding `rfqs:read` alone is offered the selector, to
  choose and apply the views the `GET` lists it — the shared ones — and neither **Save view** nor
  **Delete view**. All four are registered behind the module's presence gate with the rest of its
  admin routes. There is no separate permission code. A request without an
  admin actor is refused with `401 UNAUTHORIZED`. The static `list-views`
  segment takes precedence over `quote-requests/:id`.
- **Off-state.** While `quote_requests` is not effectively present, all four
  answer as `GET /api/v1/admin/quote-requests` does — `503 MODULE_DISABLED`.
  The rows in `quote_request_list_saved_views` are not touched.
- **Body.** `name` (trimmed, 1–160 characters, no Unicode control or format
  characters), `shared` (boolean), `filters` (an object, at most 8192 bytes as
  UTF-8 JSON), an optional `sort` (`{ field, dir }`, `field` at most 64
  characters, `dir` `asc` or `desc`, or `null`) and an optional
  `visibleColumns` (at most 64 ids of at most 64 characters each, or `null`).
  The Admin UI writes `filters` as `{ scope, organizationId?, status?, q? }`.
  Anything outside those bounds is `400 VALIDATION_FAILED`. The shapes are
  `createQuoteRequestSavedViewRequestSchema` and
  `updateQuoteRequestSavedViewRequestSchema` in `@endora-commerce/contracts`.
- **Loading is a new list read.** A view's values only set the list's
  controls; the list is then read through the ordinary
  `GET /api/v1/admin/quote-requests` as the loader, so the server applies the
  loader's own visibility and `scope=mine` resolves against the loader. A view
  never carries an organization name.
- **Two caller-relative flags.** Every view in a response carries
  `ownedByCaller` and `canModify` — `true` when the caller owns the view, or
  the view is shared and the caller is a platform admin in the sense below. The
  Admin UI enables **Delete view** from `canModify`, and before saving runs a
  best-effort duplicate-name pre-check against the listed views with
  `ownedByCaller`. The server's `lower(btrim(name))` comparison is
  authoritative: a name the pre-check lets through can still be refused with
  `409`.
- **Platform admin, for saved views,** is an admin whose request tenant context
  has `mode === 'all'` — every role except `sales_representative`. The order,
  product and quote request lists derive it the same way, and it fails closed:
  an admin whose reach cannot be resolved is not a platform admin.
  It is deliberately not the module's own `role.code === 'platform_admin'`
  test, which the list's default scope uses.
- **Refusals.** An absent view, or another admin's private view, is
  `404 NOT_FOUND` — the two are indistinguishable. A shared view the caller
  neither owns nor may modify as a platform admin is `403 FORBIDDEN`. A name
  whose key the view's owner already uses on this list is
  `409 RFQ_SAVED_VIEW_NAME_TAKEN`, *"You already have a saved view with this
  name on the quote request list. Choose a different name."*, in the request's
  language.
- **The name key** is the name trimmed and lower-cased — no accent folding. The
  rule binds the view's **owner**: a platform admin renaming a colleague's
  shared view is refused when the colleague already uses that key. Creating a
  view and changing a name's key take a transaction-scoped advisory lock keyed
  on the owner, and a unique index on `(owner_admin_user_id, lower(name))`
  backs it, so two concurrent saves under one name leave exactly one view.
- **No audit.** Saved views are personal UI configuration and do not run
  through the Command Bus. When an admin modifies or deletes a view they do not
  own, the service writes one `info` log record:
  `{ event: 'saved_view.updated' | 'saved_view.deleted', list: 'quote_request_list_saved_views', viewId, ownerAdminUserId, actorAdminUserId }`.
  That log line is the only trace.

## Quote PDF: export and send to the customer

A sales representative turns a quote request into a PDF from its admin screen,
in **every state** of the quote — except that an unshared quote can be
exported but not sent. Two buttons in the page header open the same dialog:

- **Export PDF** downloads the PDF, named after the quote's number.
- **Send PDF to customer** e-mails it.

Both appear only while the **Document templates** module is switched on (the
send also needs the transactional e-mails, which cannot be switched off), and
both need the `rfqs:handle` permission and the quote's organisation in the
representative's reach — exactly as opening the quote does. No new permission
is involved.

**Template.** The dialog offers the *Quote request* templates designed in
**Document templates** that apply to the quote's sales channel — templates for
all channels and templates of that channel, never another channel's. The
template **remembered** for this quote is preselected, else the default of the
quote's channel, else the default for all channels; when none exists only the
**built-in layout** is offered. The built-in layout is offered in English, in
Polish and in every other language of the quote's sales channel that is switched
on for translation and has all its texts; its words are this module's texts on the Translations
screen, as set for that sales channel. Choosing a different template and exporting or
sending remembers it for the quote — for every representative — and the
change is recorded in the audit log; keeping the preselected default remembers
nothing, so a later change of the default still reaches the quote. A
remembered template that was deleted is never cleared automatically: the
dialog says so and the default is used. Remembering a template does not change
the offer, its revision or its version, so it never conflicts with a
colleague's edit. **Manage PDF templates** in the dialog leads to the quote
templates for a representative who may view document templates.

**Language.** The dialog offers the languages the chosen template holds,
preselected with the requester's language when the quote's sales channel offers
it, else with that channel's default language (the system default channel for a
quote without one). Every printed text, number, amount
and date follows it, and so does the e-mail.

**Date of the quote.** The PDF prints the day the current revision was made; for a
quote without a revision, the day it was submitted, else the day it was created.
Downloading the PDF again on another day does not change it. The date and *Valid
until* are days in the time zone of the quote's sales channel.

**What the PDF prints.** The quote's **current** lines and prices, built for
the requesting representative: the header (number, date, validity date,
revision), the buyer organisation with its tax ID and address (for a personal
(B2C) Organization, only the person's name: its tax ID is an internal
placeholder and it has no head office), the requesting customer and the
assigned representative, the quote's note, the line items
table, the quote's custom fields that customers may see, and any text and logo
the template adds. Lines without an agreed price print an empty price, and the
totals that need every price are left out — the same rule as the quote
screens.

The parties block prints the payer first — its name, tax ID and address — then the
buyer and the contact; a payer that is the branch itself is printed once. A shared
quote whose payer is not yet fixed prints no payer, while an operator's draft
preview does. The block's **Show the payer** field turns the payer off, and **Payer
heading** renames it. Prices print in the quote's stored currency.

The line items table offers these fields per line: position, product name,
variant, SKU, quantity, packaging unit, quantity in packaging units, **list
price**, the customer's proposed price, price after discount, gross unit price,
**discount %**, **unit discount**, **line discount**, **value at list price**,
net value, VAT rate, VAT, gross value, the line note, the **product page URL**,
and one field per product attribute shown on the product page (a shop's *lead
time* attribute, for example). Totals: total at list prices, discounts, total net, VAT rate, VAT,
total gross.

- **List price** is the price recorded when the line was requested (see
  *Reference price*). A **discount** exists only where the agreed price is
  lower than the list price in the same currency; otherwise the discount fields
  have no value, so a column shown *only if any line has a value* disappears
  when nobody got a discount.
- The fields in bold are **internal**: customers do not otherwise see them. A
  template may print them, and the editor marks every column, detail entry and
  total that does.
- **VAT** is computed per rate from the sum of the nets at that rate and
  `gross = net + VAT`, as on the quote screens; a line's own VAT column is
  rounded per line and may differ from the VAT total by a cent. An open
  quote prints each product's present rate, one that became an order the rates
  of that order; the total's *VAT rate* has no
  value where there are several, and no VAT is printed where they cannot be read.
- The product name, SKU and attributes are read from the catalogue when the
  PDF is produced. The name is the product's name in the layout's language on
  the quote's sales channel (the system default channel's for a quote without
  one) — so an English layout of a quote made in Polish prints the English
  names. The name stored on the line is printed instead when the channel does
  not offer the layout's language, when the catalogue has no name, or when the
  product was deleted since; a deleted product also prints no SKU or
  attributes. The variant label is printed as stored.
- The **product page URL** is the product's page on the storefront of the
  quote's sales channel, in the layout's language when the channel offers it,
  otherwise in the channel's default language: the channel's *Storefront
  URL* setting, else the `STOREFRONT_BASE_URL` environment variable, followed
  by the product's storefront path (`/en/p/drill`). It is empty for a product
  deleted since the quote was made or one the channel does not carry, and when
  neither address is configured.
  It is printed only for a product the quote's organization can open on the
  channel when the PDF is produced; for an archived product, one switched off in
  that language, outside its publication window or outside the organization's
  audience, the line keeps its name, SKU and attributes and prints no URL.
  Print it as a column, or tick *Print as a link* on the product name column
  to make each name a link to its page (off by default).

The built-in layout prints position, product, quantity, list price and
discount % (both only when a line is discounted), price after discount, VAT
rate, net and gross, the line note under its line, and the totals, in English
and Polish. The variant, the SKU and the packaging unit stand under the
product's name, each when the line has it, so a long name keeps its room.

**Groups on the PDF.** A grouped quote prints each group that holds a line as
a heading row — its name and item count — then its lines, then a subtotal row
for each of the table's totals computed over the group; the lines without a
group follow under **Other items** (*Pozostałe pozycje*), then the quote's
totals as before. Positions run 1…n across the groups. The built-in layout and
every template saved before groups existed print them with no change; a
template can print the quote flat or group it by a field instead (the Line
items table's *Grouping* setting, on the Document templates page). A quote with
no group prints exactly as before. While **Document templates** is switched
off there is no PDF, as above, and the grouping on every screen is unaffected.

**Descriptions and separators on the PDF.** A line's description prints in the
detail row under the line, labelled *Description* (*Opis*), after the customer's
note; each separator prints as a bold row across the table at its place — in
a grouped quote and in a flat one, never in a table grouped by a field. A
separator of a group with no line is not printed. Both print exactly as typed.
Stored templates gain the description at the upgrade where their detail row
allows it — see *Line items table* on the Document templates page.

**Sending.** *Send PDF to customer* preselects the requesting customer's e-mail
address. The representative may remove it and add other addresses — any
well-formed address, at most **5**, duplicates merged — and an optional personal
message of up to 2 000 characters. Each address receives its own e-mail
**Quote request PDF**, with the PDF attached, in the chosen language. The
e-mail's subject and body are edited, per language and sales channel, or the
e-mail switched off, under **E-mail templates**; its variables are
`quote.number`, `quote.validUntil`, `customer.name`, `salesRep.name`,
`salesRep.email`, `channel.name` and `message`.

A successful send adds a **PDF sent** entry to the quote's **History** (who
sent it, to which addresses, with which template, in which language, and the
message) and one `quote_request.send_document` row to the audit log — never the
PDF itself, and only how many addresses it went to, not which. Customers do not see it in their own history. When the mail server
refuses one address and accepts another, the PDF stays sent to the accepted
ones, the dialog names the refused ones, and only the accepted ones are
recorded. A send is refused, with nothing recorded, when:

| Situation | Answer |
| --- | --- |
| The *Quote request PDF* e-mail is switched off, no mail server is configured, or the e-mail is not set up | `409 QUOTE_REQUEST_PDF_EMAIL_UNAVAILABLE` (`details.code`: `deactivated`, `no_transport`, `no_definition`) |
| The PDF is larger than 10 MiB | `422 QUOTE_REQUEST_PDF_TOO_LARGE` |
| The mail server refused every address | `502 QUOTE_REQUEST_PDF_SEND_FAILED` |
| More than 10 sends by one administrator within a minute | `429 RATE_LIMITED` |
| The quote is not shared with the customer yet (*Send PDF to customer* is not offered on it) | `409 RFQ_NOT_SHARED` |

**API** (all behind `rfqs:handle` — the template list accepts `rfqs:read` as well — and the quote's visibility; `503
MODULE_DISABLED` while document templates are off):

| Route | Purpose |
| --- | --- |
| `GET /api/v1/admin/quote-requests/:id/document-templates` | the templates, the remembered one, the default, the languages, the suggested language and the requester's e-mail |
| `PUT /api/v1/admin/quote-requests/:id/document-template` | remember a template (`{ documentTemplateId }`, `null` forgets) |
| `GET /api/v1/admin/quote-requests/:id/pdf?templateId=&language=` | the PDF; headers `X-Document-Template-Id`, `-Version`, `-Source`, `-Missing` |
| `POST /api/v1/admin/quote-requests/:id/pdf/send` | `{ recipients, templateId?, language?, message? }` → `{ sent, failed, templateId, templateSource, requestedTemplateMissing }` |

Templates themselves are designed in **Document templates**; see that module's
page for the editor and the line items table.

## Settings

These settings drive the module — all live under the `quote_requests`
group and are configured through the existing settings module.

| Code | Type | Default | Effect |
| --- | --- | --- | --- |
| `quote_requests.expiry_days` | integer | `0` | Expire Pending / Created from admin requests after N days without activity, unless they carry an offer that is still valid. Per sales channel: each request is held to its own channel's value, and `0` exempts a channel. Setting it expires the existing backlog — see *Background jobs*. |
| `quote_requests.default_validity_days` | integer | `0` | *Default validity of operator quotes (days)*: the days a quote an operator creates stays valid, counted from sharing it — see *Validity date*. `0` = no deadline. From `0` to `3650`; a stored value outside that range is read as `0` and logged as a warning. One value for the whole store, not per sales channel. Applies to quotes created after the change. |
| `quote_requests.visibility` | `everyone` or `own` | `everyone` | *Who sees a quote request*: whether an administrator sees every quote request or only their own — see *Who sees a quote request*. One value for all sales channels; a write for one channel is refused with `400 VALIDATION_FAILED`. |
| `quote_requests.show_add_to_quote_on_card` | boolean | `true` | Toggle the "Add to quote" button on storefront product cards. |
| `quote_requests.show_add_to_quote_on_pdp` | boolean | `true` | Toggle the "Add to quote" button on product detail pages. |
| `quote_requests.consolidate_lines_on_conversion` | boolean | `false` | *Consolidate matching lines when a quote converts to a basket*: quote lines with the same product, variant, agreed unit price and currency become one basket line with the summed quantity. Per sales channel, read for the basket's channel; applies to conversions made after the change — see [Consolidating lines of one product](#consolidating-lines). |
| `quote_requests.line_attribute_columns` | list of attribute keys | `[]` | *Attribute columns on quote lines*: the catalogue attributes whose values the line catalogue answers as columns (`columns`, each line's `values`), in the chosen order; any attribute type may be chosen. **The line catalogue answers these values to every administrator who may open the quote (`rfqs:read` or `rfqs:handle`), including administrators without catalogue access** — choose accordingly. One value for all sales channels: a per-channel write is refused. A chosen attribute that is later deleted is left out of `columns` until it is removed. **Hidden for now:** only the line catalogue routes read it and no admin screen shows it, so it is left off the Settings page and the generic settings API answers `404` for it; it can be set through the settings service only. |
| `quote_requests.kind_attribute` | attribute key | `''` | *Product kind attribute for the quote summary*: one single-select attribute whose options are the line kinds the line catalogue answers (`kind`, each line's `kindValue`). Empty answers no kind. Only single-select attributes may be chosen. One value for all sales channels: a per-channel write is refused. No admin screen shows a per-kind summary yet. **Hidden for now:** only the line catalogue routes read it and no admin screen shows it, so it is left off the Settings page and the generic settings API answers `404` for it; it can be set through the settings service only. |

## Background jobs

The expiry sweep runs **every 30 minutes** in every process that consumes
queues (`BACKEND_ROLE=worker` or `all`): a BullMQ Job Scheduler on the queue
`quote_requests.expiry.sweep`, installed by the module itself. While the module
is switched off, no tick runs.

The notification delivery worker runs beside it, on the queue
`quote_requests.notifications.deliver`: every minute, and within seconds of
every change that recorded a notification. See *Notifications*.

### Which requests it expires

Each tick reads `quote_requests.expiry_days` **for every sales channel**, and
holds each request to the value of its own channel — see
[Per sales channel](#per-sales-channel). `0` — the default — exempts a channel;
set to `0` everywhere, the sweep does nothing. Otherwise a request is moved to
`Expired` when **all four** hold:

1. **It is still open** — `Pending` or `Created from admin`. That covers a
   request waiting for the seller's first answer and an offer waiting for the
   buyer.
2. **Nothing has happened to it for its channel's `expiry_days`.** The clock is the request's
   latest history entry — the entries both parties see on the request. What
   restarts it: the submission, an edit by the customer, a revision or a note
   by the seller. What does **not**: the customer opening the request (which
   only marks the revision as seen), an assignment to another administrator,
   and any other write that adds no history entry.
3. **It carries no offer that is still valid.** When the seller put a validity
   date on an offer (`expiresInDays` → `expiresAt`), that date wins over
   `expiry_days`: the request is never expired by this sweep while the date is
   ahead, however long it has been quiet. Once the date has passed, or where
   the seller set none, the inactivity rule applies as to any other request.
4. **Its customer can see it.** An unshared operator quote is never expired —
   see *Unshared quotes and sharing*.

The sweep does not expire a request *because* its validity date passed. That
date is enforced when the buyer accepts, converts and places the order (`410`,
see *Validity date*); it does not, on its own, close the request.

### What one tick does

- **One request at a time.** The status change, the `expired` history entry
  and the notification records of one request commit together, and
  `rfq.expired.v1` is emitted once they have. A request that fails stays as it
  was; the worker process leaves it alone for two hours and then tries again,
  so requests that keep failing cannot hold up the others.
- **It cannot cross somebody's answer.** A buyer accepting or declining, and a
  seller approving, revising, cancelling or assigning, hold the request while
  they write it. The sweep skips a request that is held, and an answer to a
  request the sweep has just expired is refused with `409 VERSION_CONFLICT`:
  exactly one of the two happens.
- **A bounded batch.** A tick expires at most 500 requests, oldest first. A
  larger backlog is worked off over the following ticks.
- **Nobody is notified about an expiry that is old news.** A request that
  became due more than 24 hours before the tick that reaches it is expired,
  gets its history entry and is announced as `rfq.expired.v1` like any other,
  but no notification is recorded for it, so neither side is told — the same
  24 hours after which no notification is sent at all (see *Notifications*).
  A tick that recorded notifications wakes the delivery worker once, after its
  commits.
- **An idle tick is silent.** When nothing is due, the tick enters no system
  scope and writes no `tenant.escape_hatch` audit row.

### Turning it on expires the backlog

`expiry_days` is not applied from the day it is set: it is applied to
everything that is open. **Changing it from `0` to `N` expires, over the next
ticks, every open request that has been quiet for more than `N` days** — on an
instance that has run with `0` for a year, that can be most of the open
requests. The same holds for lowering it. Requests with an offer that is still
valid are not touched (rule 3), nor are unshared quotes (rule 4), and nobody is notified about the ones that
became due more than 24 hours earlier.

Releases up to and including 0.104.0 documented this sweep and never ran it, so
an instance that already has `expiry_days` set meets the same backlog on the
first ticks after upgrading. Set it to `0` before the upgrade to review the
open requests first.

### Per sales channel {#per-sales-channel}

`expiry_days` can be set for all channels and overridden for one, and the sweep
honours both: a request is held to the value resolved for the sales channel it
was raised on. A channel set to `0` is exempt, whatever the other channels say,
and a channel with its own number of days is held to it. A request that carries
no channel — raised before requests recorded one, or by a tool that set none —
is held to the default channel's value.

The `expired` history entry records the value that applied to the request.

Until this was fixed the sweep read one value, the default channel's, and
applied it to every request. An instance that already set a different value for
some channel therefore sees that value take effect on the first ticks after
upgrading — a channel with a lower value expires its backlog of quiet requests,
and a channel set to `0` stops expiring.

### Removing anonymised customers' texts {#customer-text-erasure-job}

Once a day, on the queue `quote_requests.customer-text-erasure`, the module looks for anonymised
customer accounts whose texts it has not removed yet — see
[When a customer account is anonymised](#when-a-customer-is-anonymised). It writes a
`tenant.escape_hatch` audit row on a day it has accounts to check.

## Data model

Three tables on top of the foundation `quote_requests` and
`quote_request_items`:

- `quote_request_revisions` — full snapshot per modify event.
- `quote_request_events` — append-only history (one row per state
  transition or modification, with discriminated-union payload).
- `quote_request_notifications` — one delivery record per history entry ×
  recipient × channel (unique on `(source_event_id, recipient_kind,
  recipient_id, channel)`), with its status, attempts, next attempt, last
  error, the time of the change it announces and when it closed. It is
  organization-scoped, deleted with the request, and holds no foreign key to
  the recipient's table. It replaced `quote_request_notification_events`, which
  the migration `20261113T081826_quote_requests_notifications_redesign.ts`
  dropped with its rows — nothing had ever delivered them.

One more table, `quote_request_customer_erasures`, records each anonymised account whose texts were
removed, when, and by which version of the rules.

`quote_requests.shared_with_customer` (not null, default `true`, so every
quote that existed before sharing did is shared), `shared_at`,
`shared_by_admin_user_id` and `share_validity_days` (the days an unshared quote
applies when it is shared; `null` = no deadline) record the sharing — see
*Unshared quotes and sharing*. Admin replies carry them as
`sharedWithCustomer`, `sharedAt`, `sharedByAdminUserId` and
`shareValidityDays`; customer replies never do. Other modules read
`sharedWithCustomer` on `quoteRequestReadPort`'s records: `carts` refuses to
fill a basket from an unshared quote.

`quote_request_items` carries the stored reference price in
`reference_unit_price`, `reference_currency` and `reference_captured_at` — all
three set or all three `null`.

Two tables hold the price negotiation lock: `quote_request_org_policies` (one
row per organization that has a value) and `quote_request_account_policies`
(one row per customer account with an override; `null` = as organization).
A missing row means the default. Deleting the organization or the customer
account deletes its row and nothing else — no quote request refers to either
table.

`quote_requests.document_template_id` holds the PDF template remembered for the
quote (see *Quote PDF*), or `null`. It has no foreign key: the template belongs
to the document templates module, and a deleted template leaves the id in
place, so the export falls back to the default and says so. Writing it moves
`updated_at` but not `version`. A `quote_request_events` row of type
`pdf-sent` records each delivered *Send PDF to customer*; it is shown on the
admin History only.

`quote_request_item_groups` holds a quote's line groups — `name` and
`position` per group, deleted with the quote request. `quote_request_items`
carries each line's `group_id` (`null` = ungrouped; deleting a group sets it to
`null`) and its `position` within its section. Each revision's line snapshot
also records the line's group and position, so the history and the customer's
comparison describe the grouping as the customer was shown it. A quote created
before groups existed reads as ungrouped, its lines in their original order.

`quote_request_list_saved_views` holds the list's saved views (see *Saved
views*). It is platform-global, not organization-scoped: it stores filter
values, never quote requests, and is not removed when the module is switched
off.

`organization_sales_rep_assignments` — the m:n relation between
organizations and admin users that the visibility model above reads —
is **not** one of them: it is owned by the `organizations` module,
which qualifies the organization with it, and this module reaches it
through that module's `organizationSalesRepScopePort`.

This module's `20260503T141344_quote_requests_workflow.ts` migration
still creates the table, for historical reasons: it was the first
migration to need it. Since issue #1033 the statement is
`create table if not exists`, and the owner's own
`20261109T144721_organizations_reach_governor.ts` creates the table
with the same shape. The table's two indexes are created only by the
owner's migration. So a platform can migrate `organizations` without
this module, and installing this module later leaves the table and its
rows as they are. A database that has already applied the migration
does not run it again. `module:uninstall quote_requests --hard` never
drops the table, its rows or the triggers `organizations` puts on it.

The canonical `quote_requests` row carries the current state plus
`current_revision_number`, `last_customer_seen_revision_number`, and
`awaiting_customer_revision_acceptance`. The customer's "what changed
since I last visited" diff is computed on read by comparing the
revision identified by `last_customer_seen_revision_number` against
the revision identified by `current_revision_number`.

### `sales_channel_id` is nullable, and stays nullable

Every request records the sales channel it was raised on, taken from
the resolved request channel. The column is nullable and will remain
so.

It was added nullable on purpose: the deploy that shipped it must not
depend on the boot-time default-channel reconciler having already run,
which is the ordinary phased shape — add nullable, start writing,
backfill, flip to `NOT NULL`. The middle step is the one that cannot
be taken here. Nothing wrote the column between the migration that
added it and the change that started populating it, so every request
raised in that window carries `null`, and no record anywhere says
which channel it came from. Projecting the system-default channel over
that gap would not recover an attribution, it would invent one — and
the sales-channel delete guard would then start refusing deletions on
evidence the platform made up.

A deployment that genuinely needs the column non-nullable therefore
deletes the null tail, or takes a per-row answer from a source that
knows one. There is no backfill script, and there deliberately never
will be one.

## Notifications

Every change of a quote request that the other side should hear about is
**delivered**: the buyer side is e-mailed, gets an entry in the storefront
notification centre and, if they opted in, a push on their device; the operators
who handle the request get an entry on the admin bell and, for a new request, an
e-mail. Who was told, how, and whether it went out is shown on the request's
**History**.

### Who is told, and when

There are two sides.

- **The buyer side** is the customer account that raised the request **plus**
  every member of its organization who may open it on the storefront — today
  the holders of the organization's *Administrator* role. A member who holds
  only *Member* rights and did not raise the request is not told, because they
  cannot open it. Deleted, blocked and anonymised accounts are left out. In a
  personal (B2C) organization the buyer side is the requester alone. A
  requester who is also an *Administrator* is told once per channel.
- **The operator side** is the administrator the request is assigned to plus
  the sales representatives assigned to the organization, each only while
  active and holding `rfqs:handle`. When none of them remains — nobody is
  assigned, or nobody assigned may handle quote requests — **every active
  administrator holding `rfqs:handle`** is told instead, and nobody without it.

| Change | Buyer side | Operator side |
| --- | --- | --- |
| A buyer submits a request | e-mail; centre entry and push for everybody but the buyer who submitted | bell and e-mail |
| A buyer re-submits a request (a new request) | as above | bell and e-mail |
| A buyer accepts the offer | as above | bell |
| A buyer rejects the offer | as above | bell |
| The request expires | e-mail, centre entry, push | bell |
| An operator shares a quote prepared on the buyer's behalf | e-mail, centre entry, push | — |
| An operator saves a new offer (revision) | e-mail, centre entry, push | — |
| An operator approves the request | e-mail, centre entry, push | — |
| An operator cancels the request | e-mail, centre entry, push | — |
| An operator sets the last missing variant of a quote the customer waits for | e-mail, centre entry, push | — |
| An order completes the request | nothing — the order confirmation covers it | — |

The buyer whose own action caused a change gets the **e-mail** as a
confirmation but no centre entry and no push: they are looking at the result.
The buyer's own draft edits, notes, *Send PDF to customer* and the other
history entries tell nobody. Nor does anything that happens to an operator's
quote before it is shared: its creation, its changes and its cancellation.

**Who is told is fixed when the change is saved.** At delivery each person is
checked again: an account that has since been deleted, blocked or anonymised,
has left the organization or may no longer open the request, and an
administrator who is no longer active or has lost `rfqs:handle`, is skipped. A
role change after the change was saved adds nobody.

### What each channel carries

- **Buyer e-mail** — one of ten e-mails in the *Quote requests* group of
  **E-mail templates**, in the recipient's language when the request's sales
  channel offers it, else in that channel's default language (for a request
  raised with no channel, the language on the account, else English). It names the request number
  and links to the request on the storefront when the channel has a storefront
  address: the `sales_channels.storefront_url` setting (*Storefront URL*), or,
  when the channel leaves it empty, the `STOREFRONT_BASE_URL` environment
  variable. With neither set it names the number and carries no link. The
  approval e-mail carries the link and **no PDF** — *Send PDF to customer* stays
  a separate action.
- **Centre entry** — one sentence naming the request by number, linking to the
  request, shown in the language the buyer is browsing in, on the request's own
  sales channel only (on every channel for a request raised with none). See the
  *Customer notifications* module's page.
- **Push** — the same sentence, under the title *Quote request update*, written in the recipient's language by the same rule as the e-mail (for a
  request raised with no channel, by the system default one; any language enabled
  on the *Languages* screen; English when that language is not enabled),
  opening the request. It needs push switched
  on for the channel, quote pushes switched on (*Notify on quote status
  changes*), the buyer's own *Quote updates* choice left on, and a device the
  buyer subscribed on that channel. See the *PWA* module's page.
- **Bell entry** — one entry per administrator, naming the request by number
  only, linking to the request's admin screen.
- **Operator e-mail** — for a submitted or re-submitted request only, in the
  administrator's Admin UI language while it is enabled on the **Languages**
  screen (English for a language that is not, or when none is saved),
  naming the request number, the organization, the buyer who acted and the
  number of lines. With `ADMIN_BASE_URL` set (the address the admin panel is
  served at), it carries an **Open the quote request** button to the request's
  admin screen, where the bell entry leads. Without it the e-mail carries no
  link and no button and still names the request number. A relative or guessed
  address is never sent.

No centre entry, push or bell entry names a product, a price or an
organization: they are read outside the request's own screen, so they say the
number and nothing more.

### The e-mails

All twelve are switched on by default. Their subject and content are edited
per language and sales channel, or each e-mail is switched off, under
**E-mail templates**; each ships English and Polish defaults.

| Code | Sent to | When |
| --- | --- | --- |
| `quote_request_customer_submitted` | buyer side | a request is submitted |
| `quote_request_customer_resubmitted` | buyer side | a request is re-submitted as a new one |
| `quote_request_customer_offer_accepted` | buyer side | a buyer accepts the offer |
| `quote_request_customer_offer_rejected` | buyer side | a buyer rejects the offer |
| `quote_request_customer_expired` | buyer side | the request expires |
| `quote_request_customer_prepared` | buyer side | an operator shares a quote prepared on the buyer's behalf |
| `quote_request_customer_revised` | buyer side | an operator saves an offer awaiting the buyer |
| `quote_request_customer_approved` | buyer side | an operator approves the request |
| `quote_request_customer_canceled` | buyer side | an operator cancels the request |
| `quote_request_customer_variant_completed` | buyer side | an operator sets the last missing variant of a quote the customer was waiting for |
| `quote_request_operator_submitted` | operator side | a buyer submits a request |
| `quote_request_operator_resubmitted` | operator side | a buyer re-submits a request |

Every e-mail can use `quote.number`, `customer.name` (the recipient),
`organization.name` and `channel.name`; the buyer e-mails also `quote.url`
(empty when there is no link, and the button is then left out). Per e-mail:
`actor.name` (the buyer who acted) for submitted, re-submitted, accepted,
rejected and both operator e-mails; `quote.previousNumber` for both
re-submitted e-mails; `reason` for rejected and canceled; `quote.validUntil` for
prepared (the date the share wrote), revised and approved; `quote.revisionNumber` for revised;
`quote.lineCount` and `quote.adminUrl` (the link to the request in the admin
panel) for both operator e-mails. `quote.adminUrl` is empty when
`ADMIN_BASE_URL` is not set, and the button is then left out. A template edited
before the link existed does not name it and renders as before.

### Late, failed and switched-off deliveries

- **24 hours at most.** A notification that could not go out within 24 hours of
  its change — a stopped worker, Redis down — is skipped as stale and never
  sent, on every channel. An expiry that became due more than 24 hours before
  the expiry sweep reached it notifies nobody (see *Background jobs*).
- **Retries.** A delivery that fails (the mail server refuses, an error) is
  tried again after 1 minute, 5 minutes, 30 minutes and 2 hours; the fifth
  failure records it as failed, with the last error. A retry never sends a
  second e-mail or push for an attempt that was already accepted.
- **An e-mail switched off** on **E-mail templates**, a buyer's *Quote updates*
  choice turned off, push switched off for the channel, no subscribed device,
  no mail server configured, or a recipient with no e-mail address: that one
  delivery is skipped, with the reason, and the other channels go out.
- **A receiving module switched off** — *Admin notifications* (the bell),
  *Customer notifications* (the centre) or *PWA* (push): its deliveries are
  skipped as *module off* when the worker reaches them, and are **not** sent
  later when the module comes back. Every other channel still delivers, and no
  quote request change ever fails because a channel is unavailable.
- **Quote requests itself switched off**: no change can happen, so nothing new
  is recorded, and the delivery worker stops. When the module is switched back
  on, the waiting deliveries go out — those still within their 24 hours.

### On the History

Under each **History** entry that notified anybody, the admin detail lists the
deliveries: the recipient (operator or customer, by name), the channel
(*Admin notification*, *E-mail*, *Account notification*, *Push notification*),
the outcome — *Pending*, *Sent*, *Failed*, or *Skipped* with the reason (older
than 24 hours, module off, switched off, no mail server configured, written to
the log only, no address or account, turned off by the recipient, no subscribed
device) — and the number of attempts. A failed delivery shows its last error
behind *Show error*. A person who can no longer be read is shown as an unknown
user. It needs `rfqs:read` or `rfqs:handle`, like the rest of the History; the buyer's view of
the request never shows any of it.

### For developers

**Recording.** `RfqNotificationService.record(em, { change, sourceEvent, rfq, actor })`
(`src/backend/services/rfq-notification-service.ts`) writes one row of
`quote_request_notifications` per recipient and channel, **in the transaction of
the change** and its history entry: a transition that rolls back leaves no
record, and one that commits always has them. Who is told is data —
`src/backend/services/notifications/notification-matrix.ts`, the table under
*Who is told, and when* as code, and the only place recipients are decided —
and the two sides are resolved by
`notifications/recipients.ts` through published ports only
(`customerAccountReadPort`, `organizationRoleReadPort`,
`organizationSalesRepScopePort`, `adminUserReadPort`, `permissionService`). The
customer side's rule is `orgWideViewerRoleIds`, the same function the
storefront's visibility check uses, so a person is never told about a request
they would get a `404` for. A record is unique per (history entry, recipient,
channel). The `prepared` change is recorded from the `shared` history entry the
share writes; records written before sharing existed name the `created` entry
and stay as they are. While a quote is unshared, `revised` and `canceled`
record nothing for the buyer side.

**Delivery.** After each committing change the writer adds one job to the BullMQ
queue `quote_requests.notifications.deliver` (fixed job id
`quote_requests.notifications.kick`, not awaited; a failure is logged at `warn`
and never fails the transition), and a Job Scheduler on the same queue ticks
every minute. The table is the queue: a tick first asks, outside any tenant
scope, whether anything is due, and only then enters the system scope; it
delivers up to 200 due records, oldest first, each in a transaction of its own
locked `for update skip locked`, so several worker processes share the table.
The consumer is registered through `ctx.worker`, so nothing runs while the
module is off. `RfqNotificationDeliveryService`
(`notifications/delivery-service.ts`) closes each record in this order:

1. its change is more than 24 hours old → `skipped_stale`;
2. the channel's owner is not present → `skipped_module_off` (decided in front
   of the port; a `ModuleDisabledError` raised by the port all the same closes
   it the same way);
3. otherwise the channel's adapter (`notifications/channel-adapters.ts`)
   delivers it.

| Channel | Owner | Delivered through | Closing |
| --- | --- | --- | --- |
| `admin_in_app` | `admin_notifications` | `adminNotificationRecordPort.recordWithin(em, …)`, on the record's transaction | `sent` |
| `admin_email` | `transactional_emails` | `TransactionalEmailSender.send`, `salesChannelId: null` | by the sender's answer |
| `customer_email` | `transactional_emails` | `TransactionalEmailSender.send`, the request's channel | by the sender's answer |
| `customer_in_app` | `customer_notifications` | `customerNotificationRecordPort.recordWithin(em, …)`, `sourceModule 'quote_requests'`, `sourceKey` = record id, on the record's transaction | `sent` |
| `customer_push` | `pwa` | `customerPushPort.push(…)`, `category 'quote'`, `sourceKey` = record id; `pwa` commits on its own | by `pwa`'s answer |

The bell and centre entries commit with the record's closing, so each is
delivered exactly once. Every e-mail is sent with
`messageId = quote_request_notification:<record id>` and every push with the
record id as its key, so a retry after a crash between the transport's
acceptance and the commit produces no second message. The sender's answer maps
`sent` → `sent`, `logged` → `skipped_logged`, `deactivated` →
`skipped_deactivated`, `no_transport` (or no sender) → `skipped_no_transport`,
and `no_definition` → `failed` at once. `pwa`'s answer maps `enqueued` → `sent`,
`skipped:customer_preference` → `skipped_preference`, `skipped:no_subscription`
→ `skipped_no_subscription`, `skipped:no_account` → `skipped_no_recipient`, and
`skipped:switched_off` → `skipped_deactivated`. A recipient who no longer
qualifies, or has no e-mail address for an e-mail, closes
`skipped_no_recipient`. Any thrown error is a failed attempt: the attempt's
transaction rolls back, and the attempt is counted in a second one with the
next try backed off 1 min / 5 min / 30 min / 2 h; the fifth failure closes the
record `failed`, with the error (at most 2 000 characters, the recipient's
address replaced by `<recipient>`) in `last_error`.

The bell titles are `notifications.<change>.title`, the centre and push
sentences `customerNotifications.<change>.title` and the push title
`customerPush.title`, all in this module's `i18n/{en,pl}.json`. The e-mail
defaults are `src/backend/email-templates/quote-notification-defaults.ts`,
pushed through `emailDefaultsPort` at boot; the definitions are the
`transactionalEmails` of `src/manifest.ts`. The module declares
`degrades-without` edges on `admin_notifications`, `customer_notifications` and
`pwa`.

**History.** `GET /api/v1/admin/quote-requests/:id/history` adds an optional
`deliveries` array (`quoteRequestDeliverySchema` in
`@endora-commerce/contracts`) to every entry whose `eventIds` contain the
records' history entry: `id`, `channel`, `recipient` (`kind`, `id`,
`displayName`, `''` once the person is gone), `status`, `attempts`, `lastError`
and `closedAt`. An entry with no records has no `deliveries` key. The customer
`GET /api/v1/quote-requests/:id` never carries it.

The *Send PDF to customer* e-mail (see *Quote PDF*) is separate from all of
this: it is sent while the representative waits and recorded as its own
History entry.

## Archived products are never quote lines

A product archived with the Catalog module's **Archive** action cannot be put
on a quote request by any path; restore it first. What each path answers:

- **A customer** — creating a request, editing a draft and resubmitting it,
  and so converting a basket, a quick-order list or a shopping list into a
  request, or cloning an order into one — gets `404 PRODUCT_NOT_FOUND`,
  exactly what a product that does not exist gets, so nothing about the
  product is disclosed.
- **An operator** — `POST /api/v1/admin/quote-requests` (create on a
  customer's behalf) and `PATCH /api/v1/admin/quote-requests/:id` (modify) —
  gets `409 PRODUCT_ARCHIVED` ("Product is archived."), with the archived
  products' ids in `details.productIds`, and nothing is written. A product id
  that does not exist still answers `404 PRODUCT_NOT_FOUND`. A line that is
  unavailable for any other reason — switched off in the request's sales
  channel or language, outside its publication window or its audience — is
  still accepted there with the `PRODUCT_UNAVAILABLE_IN_SCOPE` warning.
- **Converting an approved quote** whose product was archived after approval
  answers `409` before the customer's basket is touched.

Price lists are not affected: an archived product can still be priced.

## Conversion to order

`POST /api/v1/quote-requests/:id/convert-to-order` fills the customer's
basket with the lines of an `Approved` quote request at the agreed unit
prices, and marks the basket with the quote request it was filled from. The
order placed from that basket records it (`source_quote_request_id`) — while
the quote request is still `Approved` and at least one line is still in the
basket at the agreed price; the Orders module's page says what drops the mark.
Which channel and currency the basket is in, and who may convert, is in
[Parties: branch, contact and payer](#parties).

When an order is created with a populated `source_quote_request_id`,
an event subscriber inside the module flips the originating Quote
Request to `Completed` and populates `converted_order_id`, and nobody is
notified: the order confirmation covers it. A completed quote request cannot be ordered a second
time, and the conversion is refused while any line has no agreed unit price
(see *Agreed prices*). The subscriber waits for the order to be committed — a little over two
seconds at most — and completes nothing for an order of another organization.

With this module switched off, a basket filled earlier is still checked out, at
the agreed prices, as an ordinary order: it records no quote request and the
quote request is not completed.

### Consolidating lines of one product {#consolidating-lines}

A quote may hold one product on several lines — in two sections, or in two packaging units. With
`quote_requests.consolidate_lines_on_conversion` on, a conversion — the customer's own, or
*Prepare customer basket* by an operator — seeds those lines into the basket as **one line**.
Off (the default), every quote line is its own basket line, as before.

- **What merges.** Lines with the same product, the same variant (a line without a variant
  merges only with another line without one), the same agreed unit price compared as a value
  (`10`, `10.0` and `10.0000` are one price) and the same currency. The packaging unit is not part
  of the key.
- **The quantity** of the merged line is the sum of the lines' quantities in base pieces, so lines
  quoted in different packaging units merge too: 5 pieces and one box of 3 become 8 pieces. The
  basket line shows pieces, as every line seeded from a quote does.
- **What stays apart.** Lines that differ in price, variant or currency stay separate basket
  lines, and nothing is refused. A merged quantity above the per-line maximum (1,000,000 pieces)
  is not merged: those lines are seeded as they are.
- **Order.** The basket keeps the quote's order; a merged line sits where the first line it merged
  was.
- **Sections.** The order placed from the basket puts a merged line in the section of the first
  line it merged. A section whose lines all merged into another section's line does not appear on
  the order.
- **The quote never changes.** Its lines, revisions, customer and operator views and its PDF stay
  as quoted; only the basket is merged.
- **Per sales channel.** The value of the basket's sales channel applies. A quote with no stored
  channel, from before channels were recorded on quotes, follows the setting of the channel it
  is converted on. A change applies to conversions made after it; baskets already seeded and
  orders already placed stay as they are.
- **Rounding.** A merged line is rounded once, half-up, for the quantity ordered, as every line
  is. The order's total equals the quote's exactly when no lines merge or when the merged lines'
  unit prices have at most two decimal places. With prices of three or four decimal places it
  can differ only by that per-line rounding — two lines of 1 × 0.0050 total 0.02 together, and
  one merged line of 2 × 0.0050 totals 0.01.
- **The agreement holds at the summed quantity.** After a merge, the basket line carries the
  agreed price for the summed quantity only. The order keeps the quote's prices while that line
  stays at that quantity; the buyer cannot take part of a merged line at the agreed price, and
  two quote lines at one unit price count as one commitment. Changing the quantity moves the line
  off the agreement exactly as it moves an unmerged line off it.
- **Reorder and admin order creation never merge**, whatever the setting: only a conversion from
  a quote does.
- **Audit.** The conversion's audit entry (`quote_request.convert_to_order` or
  `quote_request.prepare_customer_basket`) records `itemCount` (basket lines), `quoteLineCount`
  (the quote's lines) and `consolidateLines` (the setting as read). The response's `itemCount`
  is the number of basket lines, as before. When an operator prepares a basket with fewer lines
  than the quote, the success message says that matching lines were merged.

## Created by an administrator: the event and its origin

A quote request an administrator creates through
`POST /api/v1/admin/quote-requests` is announced on the in-process event bus as
`rfq.created_by_admin.v1`, once, after its rows are written:

| Field | Meaning |
| --- | --- |
| `rfqId` | The new quote request. |
| `organizationId` | The organization it was created for. |
| `adminUserId` | The administrator who created it, or `null` when server code created it with no administrator present — see *Server-side writes*. |
| `origin` | What the create request carried as `origin`, or `null`. |
| `baseQuoteRequestId` | The base quote of a quote based on another one; absent otherwise. |

It is emitted when the quote is created, while it is still unshared: it is the
operator-side announcement and reaches no customer. Sharing emits no event on
the bus.

`rfq.created.v1` remains the event of a customer's own submission and is
**not** emitted on this path, so nothing that listens to it starts seeing
requests an administrator prepared.

The create request may carry an optional `origin: { type, id }` saying where
the quote request is being created from — `type` a lower-case identifier of the
sender's own (letters, digits, underscores), `id` a UUID. The module validates
the shape and hands the value on, unread, with the event: it is not stored, not
returned and changes nothing about the quote request. A module that recognises
the `type` may act on it — the CRM module links such a quote request to the
opportunity it was created from. The customer's own endpoint accepts no such
field.

The create screen (`/quote-requests/new`) reads the same from its query string
when another screen opens it: `originType` and `originId`, `organizationId` and
`customerAccountId` to preselect the customer, and `returnTo`, a path inside
the Admin UI to go back to once the quote request exists.

The screens that open it this way, besides an opportunity's:

- **A project.** Its linked records offer **New quote request**, which opens
  this screen with the project as the origin (`originType=projects_project`),
  the project's organization as the branch when it has exactly one, and the
  way back to the project. This module hands the origin on as above; whether
  the new quote request is then linked to the project is the Projects module's
  rule, described on its own page.
- **An organization's Sales tab.** This module adds a **New quote request** panel
  there, shown to whoever handles quote requests, with one action of the same
  name: it opens this screen with the organization as the branch — the payer
  preset by the usual rules, the contact picked on the screen — and the way back to the Sales tab, with no origin.
  Back on the tab, the panel says *Quote request … created.*, naming its
  number, with a link to open it; when the number cannot be read it says so
  without it. The panel needs neither CRM nor Projects, and alone it is enough
  for the Sales tab to be offered. It is gone while this module is switched off.

## Server-side writes

Another module, an overlay module or an integration worker (an ERP or CRM
connector) writes a quote request through **`quoteRequestCommandPort`**, the
QuoteRequest aggregate's write port, declared as `QuoteRequestCommandPort` in
`@endora-commerce/contracts`. It never writes this module's tables itself.

| Method | Audit action | What the admin does the same way |
| --- | --- | --- |
| `create(input, options?)` | `quote_request.create_on_behalf` | `POST /api/v1/admin/quote-requests` |
| `update(id, patch, options?)` | `quote_request.modify` | `PATCH /api/v1/admin/quote-requests/:id` |
| `setCustomFieldValues(id, merge, options?)` | `quote_request.custom_fields.update` | — (the admin sends values with `PATCH`) |
| `assign(id, { adminUserId }, options?)` | `quote_request.assign` | `POST /api/v1/admin/quote-requests/:id/assign` |
| `reassign(id, { toAdminUserId, operationId, expectedAdminUserId, orUnassigned?, requireOpen?, journal? }, options?)` | `quote_request.assign` | one record of `POST /api/v1/admin/quote-requests/bulk/assign` — answers `moved`, `unchanged` or `skipped` with a reason instead of refusing |
| `approve(id, { note? }, options?)` | `quote_request.approve` | `POST /api/v1/admin/quote-requests/:id/approve` |
| `cancel(id, { reason }, options?)` | `quote_request.cancel` | `POST /api/v1/admin/quote-requests/:id/cancel` |
| `sendDocument(id, input, options?)` | `quote_request.send_document` | `POST /api/v1/admin/quote-requests/:id/pdf/send` |

**One write path.** Each method runs the same Command the admin endpoint runs,
built by the same factory and run by the same runner, so the two cannot write
differently: one audit entry with the same state, the same history entries and
revision, the same notifications to the buyer and the team — delivered once —
and the same event (`rfq.created_by_admin.v1`, `rfq.modified.v1`,
`rfq.approved.v1`, `rfq.canceled.v1`). Inputs are the endpoints' request
bodies, validated with the same schemas, and refusals are the endpoints' errors
with their codes.

**Who wrote it.** The actor is the ambient one, never a parameter: an
administrator inside an admin request, or under `withSystemScopeActingFor`;
the **system** actor under `withSystemScope` in a worker. A write with no
administrator shows as *System* in the quote request's history and keeps the
current assignee, and a quote created that way has no creating or assigned
administrator. The port checks no permission — the caller is the gate — so
never resolve it for a customer-facing route.

**Options** (the last parameter of every method):

- `source` — a lower-case code naming the integration (`erp`, `pim.sync`, at
  most 64 characters), recorded as the audit entry's own `callerSource` beside the
  actor. It is what tells two integrations apart when both write as the
  system. Any other value is refused with `422 VALIDATION_FAILED` before
  anything is written.
- `expectedVersion` — the `version` you read; a request that has moved on is
  refused with `409 VERSION_CONFLICT`, as an `If-Match` is. `create` and
  `sendDocument` ignore it.
- `extensions` — input for command hooks on the action. None of the port's
  actions is hookable (the module's one hookable action is the buyer's
  submission, below), so any key is refused with
  `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.

**From a worker, name the channel.** `create` raises the request on
`salesChannelId`, else on the channel of the current request; a worker has no
request, so without `salesChannelId` the create is refused with
`422 RFQ_SALES_CHANNEL_NOT_ALLOWED` (`no_channel`).

**A quote the port creates starts unshared**, exactly as one an operator
creates in the Admin UI (see [Unshared quotes and sharing](#unshared-quotes-and-sharing)): the customer
cannot see it and no notification goes out. Its validity is kept in days —
`expiresInDays`, else the default validity setting — and becomes a date only
when the quote is shared. An `update` of an unshared quote stores the days and
tells the customer nothing, and a `cancel` of one is silent too; the events are
still emitted, with `sharedWithCustomer` on the record for a subscriber to
check. **The port cannot share a quote:** an operator shares it in the Admin
UI, and only then is the customer notified.

**Custom-field values alone.** `setCustomFieldValues` takes a `merge` — a
function from the current values to the new ones — and runs it inside its
Command. The module does not validate: call `CustomFieldValuePort.validateAndMerge`
inside the merge. Unlike `update`, it records no revision and notifies nobody;
the audit entry names the changed keys, never their values, and a merge that
changes nothing writes nothing.

**Deliberately not offered:** resubmitting, accepting or rejecting a revision,
and converting to an order. They are the buyer's own decisions, taken in the
storefront. Nor is sharing, which is the operator's decision in the Admin UI.

**When the module is off**, resolving the port fails closed with
`503 MODULE_DISABLED` and nothing is written. A module that uses it declares
`quote_requests` in its manifest's `dependencies`, or as a
`nonBindingDependencies` edge `refuses-without`, and resolves the port per use.

## Hookable actions

The buyer's two submissions are declared hookable, so another module — a
deployment's overlay module or an installed package — can take part in them. A
buyer's create **is** the submission: one write raises the request as *Pending*,
with its lines, revision 1, the *Created* and *Submitted* history entries and
the notifications of a new quote request. There is no draft submitted later.
*Submit again* is the same write over an earlier request's lines: a **new**
request, with a *Re-submitted* entry, that leaves the earlier one as it was. It
keeps the earlier request's representative where it can (see *Submit again*
above), so a hook may find `assignedAdminUserId` set; its `assign` replaces it.

Register a command hook against the ref in `QUOTE_REQUEST_HOOKABLE_ACTIONS`
(`@endora-commerce/contracts`) and list `quote_requests` in your manifest
`dependencies`. A `beforeCommit` hook runs inside the write's transaction: it
may write its own tables or run a command through `ctx.run`, and it may refuse
the write with a code of its own, which rolls the write back. An `afterCommit`
handler is delivered through the platform's outbox after the commit, at least
once. How hooks run, are ordered and are refused is on the *Command Bus*
architecture page. The admin's *Command hooks* screen lists every action, the
hooks registered on it and the outbox rows waiting or failed.

| Action | Ref | Written by | Hook data |
| --- | --- | --- | --- |
| `quote_request.create` | `QUOTE_REQUEST_HOOKABLE_ACTIONS.create` | `POST /api/v1/quote-requests`, and every in-process `RfqCustomerPort.createForCustomer` (a basket, a shopping list or a quick order turned into a quote, an order cloned into one) | `quoteRequestId`, `organizationId`, `customerAccountId`, `salesChannelId`, `assignedAdminUserId`, `itemCount`, and `assign(adminUserId)` in `beforeCommit` |
| `quote_request.resubmit` | `QUOTE_REQUEST_HOOKABLE_ACTIONS.resubmit` | `POST /api/v1/quote-requests/:id/resubmit` | the same, `quoteRequestId` being the new request, plus `sourceQuoteRequestId` |

Both offer both phases. `quote_request.create` announces `rfq.created.v1` on
its commit; `quote_request.resubmit` announces no domain event, as before. The outbox row carries the same ids as the hook data,
with `assignedAdminUserId` as it was when the write committed, and is routed to
the request's Organization: its handler runs in a context pinned to it. Both
carry **ids, codes and counts only**: never the header note, the lines, the
products or the prices. A buyer's create stores no custom-field values, so
neither names any. A hook that needs more reads the request through
`quoteRequestReadPort` — after the commit, since that port does not see the open
transaction. No route or port passes `extensions` to these actions yet.

### Routing a submitted request to a representative

A `beforeCommit` hook sets the request's assignee **inside the submission** by
calling `assign(adminUserId)` on its data — not through the admin endpoint, and
not by a second write after the commit, when the new-request notification would
already have been fixed for whoever was assigned then, which is nobody.

```ts
import { ERROR_CODES, QUOTE_REQUEST_HOOKABLE_ACTIONS as QR } from '@endora-commerce/contracts';

ctx.commandHooks([
  {
    id: 'route-to-representative',
    on: QR.create,
    phase: 'beforeCommit',
    handler: async ({ data }) => {
      for (const candidate of await myRoutingRule(data.customerAccountId, data.organizationId)) {
        try {
          await data.assign(candidate);
          return;
        } catch (error) {
          if ((error as { code?: string }).code !== ERROR_CODES.RFQ_ASSIGNEE_NOT_ELIGIBLE) throw error;
        }
      }
    },
  },
]);
```

- **Who may be assigned.** The same rule as everywhere else (see *Who may be
  assigned to a quote request* below). Anyone else is refused with
  `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` and nothing is written, so a hook may catch it
  and try its next candidate. Uncaught, it refuses the buyer's submission, and
  the buyer reads a sentence worded for them (token `submission`).
- **It is audited in the same write.** `assign` runs this module's own
  `quote_request.assign` command as a child of the submission: its own audit
  entry, with the hook's module id as its `callerSource`, beside the unchanged
  `quote_request.create` or `quote_request.resubmit` entry. A module id that is
  not a valid caller code (one that starts with `_`, say, or is longer than 64
  characters) is recorded mapped to one: lower-cased, every character outside
  `a-z`, `0-9`, `_`, `.` and `-` replaced with `_`, anything before the first
  letter dropped (`module` when nothing is left), and cut to 64 characters, so
  the submission is never refused for it. Assigning the current assignee again
  writes nothing.
- **The notifications go to the assignee.** The operators told about a new
  request are the assignee and the Organization's representatives (see
  *Notifications*). After `assign` they are recorded again, so the assignee is
  told, in the same transaction.
- **Only while the hook runs.** `assign` throws when called from anywhere but a
  running `beforeCommit` hook on the action whose data carries it. A hook
  ordered after another sees the other's choice in `assignedAdminUserId`.

The buyer's draft edit, their answer to an offer, the conversion to an order
and every operator write are not hookable.

### Who may be assigned to a quote request

One rule, wherever an administrator is named as a request's assignee — the
admin endpoint `POST /api/v1/admin/quote-requests/:id/assign`,
`quoteRequestCommandPort.assign` and a hook's `assign`. The administrator must:

- be **active** (not deactivated or deleted);
- hold **`rfqs:handle`** (or the wildcard role);
- **reach the request's Organization** — their own admin scope includes it,
  which for a sales representative is the representative rule (assigned, roll-up
  or an Organization nobody is assigned to).

Anyone else is refused with `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` before anything is
written. Clearing the assignee (`null`, on the port) is always allowed. Saving
an offer, approving and cancelling still make the administrator who does it the
assignee, without asking the rule: on the admin endpoints that administrator
already meets it.

## Events offered to outbound webhooks

The module contributes two event types to the `webhooks` module's
`webhookEventRegistry`, so a webhook subscription can name them while both
modules are switched on. The payload is sent whole; the strict schemas are
`QUOTE_REQUEST_WEBHOOK_EVENT_SCHEMAS` in `@endora-commerce/contracts`.

| Event | Sent when | Payload, beside `eventId` and `occurredAt` |
| --- | --- | --- |
| `rfq.created.v1` | A customer submits a quote request. A quote request an administrator creates is `rfq.created_by_admin.v1`, which is not offered to webhooks. | `rfqId` (UUID), `organizationId` (UUID) |
| `rfq.expired.v1` | The expiry sweep (`RfqExpiryWorker.sweep()`) moves a quote request to `Expired`. One event per quote request. Nothing else sends it, so it occurs only where that sweep runs. | `rfqId`, `organizationId` |

- **No content leaves.** The payloads carry the two identifiers and nothing of
  the request: no line, quantity, price, note, customer or administrator. A
  receiver reads the quote request through the API with its own permissions.
- **One Organization's data.** A platform-wide subscription receives every
  Organization's events. A subscription bound to an Organization receives only
  the events whose `organizationId` is that Organization — never another's.
- **After the write.** `rfq.created.v1` is sent once the request, its lines and
  its history are saved; a submission that is refused sends nothing.
  `rfq.expired.v1` is sent after the status change is saved.
- **While the module is switched off** neither type is offered and a new
  subscription to them is refused; stored subscriptions are kept and receive
  nothing until it is back on.

No other quote-request event is delivered to webhooks: approval, modification,
cancellation and conversion are announced on the in-process event bus only.

## Line items on the Create quote request screen

The admin screen that drafts a quote request on a customer's behalf
(`/quote-requests/new`, sent as `POST /api/v1/admin/quote-requests`) adds
products in two ways:

- **Browse products** opens the admin's shared product browser on the
  **Active** tab: the catalogue in pages, with status tabs and their counts, a
  type filter and a search by SKU, slug or name. The selection survives page,
  page-size and filter changes, and **Add N** adds every ticked product as a
  line of quantity 1 — at most 200 in one step. Inactive products may be
  added. Archived products are not offered: the browser has no Archived tab
  and its **All** tab leaves them out. Grouped and bundle parents are listed
  with their reason and cannot be ticked. A product already on the request can be added again, as a
  line of its own — for instance to put it in a second group.
- **Quick add by name or SKU**, beside it, appends one product under the same
  rules. An archived product is listed in its results, disabled, with the
  reason *archived*, as on the order create screen.

Both are disabled, each with a hint, for an operator without `catalog:read`.

Each line shows the product's name and SKU, an editable whole-number quantity,
an editable agreed unit price and a remove action.

**The agreed unit price is prefilled from the customer's current price**, through
`POST /api/v1/admin/price-books/resolve` for the chosen customer and the
line's quantity. **Lines are priced in batches**: the lines added together — one
confirm of *Browse products*, or the lines re-priced after a customer change — go
in one request of up to 200 lines, with at most two requests in flight, so 1,000
lines take about five requests. Each answer is matched to its line by the line's
key, never by its position in the reply; a line the reply leaves out has no
price. A price is prefilled
only once a customer with an organization is chosen — lines added before that
are prefilled then — and an answer is applied only while it still matches the
line's product, quantity and customer. Where no price resolves the field stays
empty. **A price typed by hand is never overwritten**: changing the quantity
leaves it as it is. A prefilled price follows the quantity instead: it is
resolved again for each new valid quantity, and cleared as soon as the
quantity is not a whole number of 1 or more — it no longer answers any
quantity — then resolved again once the quantity is valid. Changing the
customer clears every price that was not typed by hand and resolves it again
for the new customer, so such a price may become empty.

**A price that could not be fetched is not "no price".** When the server refuses
a price request because too many requests were made (`429`), the screen waits as
long as the answer's `Retry-After` asks — and sends no other price request in
the meantime, since they share one budget — then asks again. A server fault or a
lost connection is asked again after 1, 2, 4 and 8 seconds. A failed batch is
asked again as a batch, with only those of its lines that still ask the same
question (a line removed, repriced by hand or given a new quantity meanwhile is
left out), at most four more times; then each of its lines says *The price could
not be loaded.* and offers **Try again** for that line. Lines of other batches
are not affected. Any other refusal goes straight to that state. Until the
line has a price, **Create and share** stays disabled and says that some
prices could not be loaded.

**Two buttons create the quote**: **Save without sharing** creates it unshared, and
**Create and share** creates it and shares it with the customer — see
*Unshared quotes and sharing*.

**An incomplete line is marked, never dropped**; every line on screen is sent.
A line with a quantity that is not a whole number of 1 or more, or a price that
is not a number of 0 or more, keeps both buttons disabled until it is fixed or
removed. A line with **no price yet** may be saved: **Save without sharing** stays
available, and only **Create and share** waits until every line is priced. The
running total counts the lines that have both a valid quantity and a price. A
customer without an organization still shows the existing warning, since a
quote request needs one.

**Validity.** The *Valid for (days from sharing)* field is filled with the
store's default (`quote_requests.default_validity_days`, read from
`GET /api/v1/admin/quote-requests/create-defaults`). Empty or 0 means no
deadline. While the default is being read, or when it cannot be read, the
field stays empty with the placeholder *Store default*, and the server gives
the quote the default. While the default is still loading and no days were
typed, **Create and share** waits.

**The sales channel the request is raised on** is chosen under the customer,
among the active sales channels of the customer's organization. When the
organization has exactly one, it is preselected; when it has several, choose one —
both buttons stay disabled until you do. When the organization has no
active sales channel, the screen says so and both buttons stay disabled
until the organization is assigned to one. The channel is sent as
`salesChannelId`: the request is stored on it, its line names are taken in that
channel's default language, and its availability is judged there. The agreed
prices are prefilled on that channel too, and choosing another channel clears
every price not typed by hand and resolves it again. Without the field the
request is raised on the channel the admin request itself resolves to — the
system default, unless the request names another with `X-Sales-Channel`. Either
way the server checks the channel: one that is not one of the organization's
active sales channels — unknown, assigned only to other organizations, or
inactive — is refused with `422 RFQ_SALES_CHANNEL_NOT_ALLOWED` before anything
is written, also when no channel was chosen and the fallback is not one of
them. When the organization's channels cannot be read — the read fails or is
refused, for instance on a network error — the screen says so with a **Retry**
button, and both buttons stay disabled until they have been read;
while a retry is under way the button is inactive. Agreed prices are prefilled
only once a channel is settled.

When a line's product is not available to the customer on that channel —
switched off there, outside its publication window or outside its audience —
the request is still created and the answer names the line in `warnings` with
`PRODUCT_UNAVAILABLE_IN_SCOPE`. The screen then stays open and lists those
products under **Quote request created with warnings**, and **Open quote** goes
on to it; the request cannot be sent a second time from there. The quote is
unshared, also after **Create and share**: nothing is shared, and the screen
offers **Share with customer** beside **Open quote**.

**Product visibility rules.** While that module is on, a restricted
administrator's line whose product they do not see is refused with
`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` on this screen and, for a new line or
a changed variant, on **Modify**: the line is marked *Outside your visibility
category. Remove this line to continue.*, the message is shown once, and both
create buttons (on **Modify**, **Save revision**) stay disabled, with the reason
*Remove the marked lines to continue.* under them, while the marked line would
still be sent; nothing is saved. A product such an administrator sees only at
price 0 carries the marker *no fixed price* in the product picker and the
browser, and on the line while it has no agreed price above 0 (the customer's
desired price that **Modify**'s field opens with is not agreed — the product
visibility rules module's page says exactly when the marker goes). The marker
is information only: it blocks no save, share or approval and does not affect
`QUOTE_INCOMPLETE`. The module's own page describes both.

## Panels on the quote request screen

The admin zone `quote_request.detail.after` is mounted once at the end of a
quote request's screen, below the card that holds its tabs, and hands a
contribution `{ quoteRequestId }`. A module adds a panel by declaring
`zoneComponent('quote_request.detail.after', …)` in its own admin
contributions; this module names no contributor and imports none. With nothing
contributed — no such module, the module switched off, or a person without the
panel's permission — the zone renders nothing and the screen is exactly the one
without it.

The admin zone `quote_request.detail.sidebar` is mounted once, in a sidebar
card beside the tabs, and hands a contribution the same `{ quoteRequestId }`,
with `baseQuoteRequestId` for a quote based on another one the reader may read,
and `quoteRequestVersion`: the request's version on screen, which grows when
the request is written, so a contribution knows to read again what follows from
it.
Each contribution is a section of that one card. The sidebar is drawn only
while something fills it, so with nothing contributed the screen has one
column, exactly as without the zone. The CRM, Projects and Tasks modules
contribute the opportunity a quote request is linked to, its project and its
tasks here; contributions to `quote_request.detail.after` keep working
unchanged.

The admin zone `quote_request.create.origin` is mounted at the top of the
create screen, and only while the screen was opened from another record
(`?originType=&originId=`). It hands a contribution
`{ originType, originId }`, exactly as the screen was given them and as it
sends them on the create request; there is no request id yet. This module reads
neither value, so the module that owns the origin type names the record: the
Projects module says which project the new request will be linked to. With
nothing contributed the screen is the one without the zone.

Other modules may also add tabs to the quote request screen, between **Modify**
and **History** (after **Overview** on a closed request), through the
record-tab zone `quote_request.detail.tabs`, which hands a contribution the
same `{ quoteRequestId }`. The open tab is part of the address (`?tab=`), and
every write a contributed tab makes applies immediately. The *Admin record tabs* guide, in the Architecture section of this documentation, explains how.

## Global search

The admin's global search (the command palette, ⌘K / Ctrl+K) finds quote requests. This module offers the fields below; which of them are used is chosen on the Global search configuration screen.

| Field | Searched by default |
| --- | --- |
| Quote request number | yes |
| Organization name | yes |
| Customer name or e-mail | yes |
| Customer's note | no |

A result shows the number, the organization, the date submitted and the status, and opens the quote request. A quote request made in the admin shows *Shared* or *Not shared* in place of *Created from admin*. Quote requests appear for a role holding `rfqs:read` or `rfqs:handle`, with the same organization visibility as the Quote Requests list.

## When organizations are merged {#when-organizations-are-merged}

Quote requests and their notifications move to the organization that stays. It keeps its own
quote request policy; if it has none, it takes the duplicate's. See *Merging duplicate
organizations* in the Organizations documentation.
