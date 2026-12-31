---
title: Returns
description: Returns and complaints (RMA) — submission, verification, reverse-logistics shipments and settlement over a configurable status graph
---

# Returns (`returns`)

Returns & complaints (Refunds, RMA). Manages the lifecycle of a return or
complaint case raised against a completed order — submission, verification and
RMA-number assignment, reverse-logistics shipments, and settlement (money
refund, store credit, replacement, or repair) including the corrective invoice.
Mirrors the `orders` module's configurable status-graph workflow.

## Public surface

Admin routes are gated by `returns:read` (read) / `returns:write` (mutations). The
case page offers *Authorize*, *Reject* and *Move to …* only where the status graph
allows the move, and without `returns:write` it is read-only. It links the order for
a holder of `orders:read` and the corrective invoice for a holder of `invoices:read`.
It names the customer and the organization the case was filed for, and links them for a
holder of `customers:read`. An administrator who may not see the account gets no name, and
neither does anyone once the account's personal data is erased. Under each product it shows
the reason in the administrator's language (one switched off since included), the
description as the customer wrote it, and the serial number, each only when there is one.
A case is rejected with *Reject* only, which asks for the reason, and a case the
settlement form is shown for is resolved by settling it: neither has a *Move to …* button.

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `GET /api/v1/orders/:orderId/returnable` | customer | Returnable lines + eligibility for an order |
| `GET\|POST /api/v1/orders/:orderId/withdrawal` | customer who placed the order | Whether a consumer may withdraw from the contract / the confirmed withdrawal (see *The withdrawal function*) |
| `POST /api/v1/returns` | customer | Open a return/complaint case — against an order, or a complaint without one (see *Complaints without a platform order*) |
| `GET /api/v1/returns/form-config` | customer | What the form offers: complaints without an order, proof of purchase, the clauses, the file limits |
| `POST /api/v1/returns/uploads` | customer | Upload one file (multipart) before the case is filed (see *Attachments*) |
| `POST /api/v1/returns/:id/attachments` | customer | Add one file (multipart) to a filed case |
| `GET /api/v1/returns/:id/attachments/:attachmentId/file` | customer | Download a file of a case the caller may see |
| `GET /api/v1/returns` | customer | List the caller's cases, or the Organization's (see *Who may open, see and act on a case*) |
| `GET /api/v1/returns/:id` | customer | Case detail (customer-visible comments only) |
| `POST /api/v1/returns/:id/comments` | customer | Reply on a case |
| `POST /api/v1/returns/:id/select-delivery-method` | customer | Choose a return delivery method |
| `POST /api/v1/returns/:id/attachments` | customer | Attach a file to the case |
| `POST /api/v1/returns/:id/cancel` | customer | Withdraw the case |
| `GET /api/v1/returns/reasons` | customer | Active reasons for the storefront form |
| `GET /api/v1/returns/guest/availability` | anonymous | Whether this channel accepts complaints from guests (see *Complaints from guests*) |
| `POST /api/v1/returns/guest/verifications` | anonymous | Send a one-time link to confirm an e-mail address |
| `POST /api/v1/returns/guest/sessions`, `DELETE …/sessions/current` | anonymous | Redeem the link into a guest session / end the session |
| `GET /api/v1/returns/guest/form-config`, `POST …/guest/uploads`, `POST …/guest/cases` | guest session | The guest form's configuration, its file uploads, and filing the complaint |
| `GET /api/v1/returns/track`, `POST …/track/comments`, `POST …/track/attachments`, `GET …/track/attachments/:attachmentId/file` | tracking link | Read the case, reply, add a file, download a file — the token travels in the `X-Returns-Tracking-Token` header |
| `GET /api/v1/admin/returns` | admin | List/filter/search cases + per-status counts |
| `GET /api/v1/admin/returns/export` | admin | CSV export of the current view |
| `POST /api/v1/admin/returns/bulk-transition` | admin | Bulk status change (skips disallowed) |
| `GET /api/v1/admin/returns/:id` | admin | Case detail (incl. internal comments) |
| `POST /api/v1/admin/returns/:id/authorize` | admin | Assign RMA number, advance to `authorized` |
| `POST /api/v1/admin/returns/:id/reject` | admin | Reject with a mandatory reason |
| `POST /api/v1/admin/returns/:id/transition` | admin | Guarded status transition |
| `GET\|POST /api/v1/admin/returns/:id/settlement` | admin | Prefill / execute settlement |
| `POST /api/v1/admin/returns/:id/settlement/preview` | admin | What a settlement would come to; nothing is written |
| `PUT /api/v1/admin/returns/:id/delivery-refused` | admin | Mark a return's parcel refused and never delivered, or clear the mark, before settlement (see *A parcel refused and never delivered*) |
| `PUT /api/v1/admin/returns/:id/corrective-invoice/replacement` | admin (`returns:write`) | Enter, or correct, the number and date of the document that replaces a corrective invoice still to be issued (see *A settlement started and not finished*) |
| `PUT /api/v1/admin/returns/:id/refund-payout` | admin (`returns:write`) | Confirm that a refund sent by hand was paid out (`paidOut: true`), or take that back (`false`; see *A refund that a person pays out*) |
| `POST /api/v1/admin/returns/:id/debit-note` | admin (`returns:write`) | Issue the debit note of a settled case's damages that failed or waited for `invoices` (see *Fee or damages withheld on a return line*) |
| `PUT\|DELETE /api/v1/admin/returns/:id/consumer-withdrawal-mark` | admin (`returns:write`) | Mark a return as a consumer's withdrawal, or correct the mark / undo it (see *Mark a return as a consumer's withdrawal*) |
| `POST\|DELETE /api/v1/admin/returns/:id/alternative-consent` | admin | Record / revoke the consumer's consent to a resolution other than a refund (see *Consumer withdrawal*) |
| `GET\|PUT\|DELETE /api/v1/admin/returns/:id/refund-account` | admin (`returns:write`) | Read the whole number of the account a consumer's refund goes to / record it, with or without the consent to a transfer / delete both (see *The account of the refund*) |
| `GET /api/v1/admin/returns/customer-accounts/:customerAccountId/refund-accounts-kept` | admin (`returns:read`) | How many of the account's cases would keep their refund account number if it were erased now (see *The account of the refund*) |
| `GET\|POST /api/v1/admin/returns/:id/comments` | admin | List / add comment (visibility + notify; see *Notifications*) |
| `GET /api/v1/admin/returns/notification-health` | admin | Where the new-case e-mail goes to nobody (see *Notifications*) |
| `GET /api/v1/admin/returns/withdrawal-readiness` | admin | Whether private customers can order while no product is marked as returnable (see *Returnable products*) |
| `GET\|POST /api/v1/admin/returns/:id/shipments` + `/:shipmentId/receive` | admin | Return shipments |
| `GET /api/v1/admin/returns/:id/attachments/:attachmentId/file` | admin | Download a case's file |
| `POST /api/v1/admin/returns/:id/guest/tracking-link` | admin | Send a guest a new tracking link (see *Complaints from guests*) |
| `POST /api/v1/admin/returns/:id/guest/erase` | admin (`returns:erase_personal_data`) | Erase a guest's personal data from a case at once |
| `GET\|POST /api/v1/admin/returns/clauses`, `PATCH\|DELETE …/clauses/:id` | admin | The clauses of the returns form (see *Clauses*) |
| `GET\|POST /api/v1/admin/returns/list-views` | admin | The caller's own saved views plus every shared one / save a view |
| `PATCH\|DELETE /api/v1/admin/returns/list-views/:id` | admin | Change / delete a saved view (owner, or a platform admin for a shared one) |
| `…/statuses`, `…/transitions`, `…/reasons`, `…/delivery-methods` | admin | Configuration |

## Who may open, see and act on a case

On the storefront a buyer's reach follows their organization role. This module
declares two organization permissions, which an Organization's administrator
grants per role:

| Permission | Code | *Member* holds it |
| --- | --- | --- |
| **Create returns and complaints** | `returns.create` | yes (member default) |
| **View the organization's returns and complaints** | `returns.view_organization` | no |

*Administrator* holds both, as it holds every permission. One code covers returns
and complaints alike: they are one form and one route.

- **Opening a case** (`POST /api/v1/returns`) needs `returns.create`. Without it
  the request is refused `403 ORGANIZATION_PERMISSION_REQUIRED`, naming the
  permission, before the order is read; nothing is created.
- **Which orders a case may be opened for**: any order the buyer may read — the
  orders they placed, and a colleague's order when their role holds the `orders`
  module's **View the organization's orders** (`orders.view_organization`). The
  rule is the `orders` module's, through `OrderReadPort.findByIdForCustomer`, so
  it matches the order list. An order out of reach answers `404` to the
  returnable-lines read and to the submission alike. A case opened from a
  colleague's order is filed in the name of the member who opened it: its
  e-mails go to them, and the colleague who placed the order sees the case only
  with `returns.view_organization`.
- **Seeing cases** (`GET /api/v1/returns`, `GET /api/v1/returns/:id`): the cases
  the buyer filed, or — with `returns.view_organization` — every case of their
  Organization, and of its subtree for a head-office login with roll-up enabled.
  Roll-up widens the reach; it never grants the permission. A case out of reach
  answers `404`, never `403`. Each case in the list carries `customerAccountId`,
  the member who filed it.
- **Acting on a case** — commenting, attaching files, choosing the return
  delivery method and cancelling — stays with the member who filed it, whatever
  anyone else's permissions; to anyone else these requests answer `404`. None of
  them needs `returns.create`, so a member whose role loses it can still follow
  up the cases they already filed. Reading an order's returnable lines needs no
  permission either.

Before organization roles, every buyer — administrators included — saw and
opened cases for the orders they placed only. *Member* keeps exactly that; an
administrator now sees every case of the Organization and may open a case from a
colleague's order.

On the storefront:

- **Returns** (`/returns`) lists the cases the member may see. A colleague's case
  is marked *Filed by a colleague*. **Start a new return** is offered only to a
  member whose role holds `returns.create`; the order page offers its return or
  complaint entry on the same rule.
- Without `returns.create`, the new-case page (`/returns/new`) says so instead of
  showing the form: *"Your role does not include the “Create returns and
  complaints” permission, so you can't start a return or a complaint. Ask your
  organization's administrator if you need it."*
- A colleague's case opens read-only. The page offers no comment box,
  attachment upload, return delivery choice or cancel button, and says why in
  one line: *"This case was filed by a colleague. You can read it, but only they
  can add messages or change it."* The filer's messages are labelled
  *Colleague*, not *You*.

When the module is switched off, both permissions leave the Organization's
permission catalogue and every member's effective permissions; a role's stored
grant is kept and applies again when the module is switched back on.

## Status machine (configurable)

The case lifecycle is **admin-configurable** (`return_statuses` +
`return_status_transitions`, seeded on install). Defaults:

- **new** (initial) → **authorized** → **received** → **resolved** → **closed** (terminal)
- **rejected** (terminal) reachable from new/authorized/received; **cancelled** (terminal) from new/authorized.

Transitions are enforced; the initial status is immutable; terminal statuses
have no outgoing edges. Each transition emits templated `return.status.*`
before/after events and is written to the audit log — whether it had a reason
(`hasReason`), never the reason's text.

A customer and a guest read a status in the language of the page, any language
enabled on the Languages screen: its name in that language, then a name stored
for the same primary language, then its default name, then its English name,
then its code.

In the admin, a status and a return reason are named in every language enabled on
the Languages screen: the editor has one field per language, and one name is
enough. A name stored in a language that is no longer enabled is still shown, and
a save keeps it.

## Notifications

Every e-mail below is a transactional e-mail an operator edits, and may switch
off, under **Transactional emails** (group *returns*), shipped in English and
Polish. Each names the case by its **reference**: the RMA number once there is one, and until then `#`
followed by the first eight characters of the case id (`#3F9A21C0`). The same
reference is the case's link text in the admin list and its title on the detail
page, and the admin search finds a case by it, with or without the `#`.

| E-mail | Sent to | When |
| --- | --- | --- |
| *New return or complaint* (`return_new_case`) | the addresses in **New-case recipients** | a case is filed |
| *Return or complaint received* (`return_submitted`) | the customer who filed the case | a case is filed |
| *Withdrawal from the contract received* (`return_withdrawal_acknowledgement`) | the address the consumer stated, and the address of their account when it is another one | a consumer withdraws from the contract, instead of *Return or complaint received*. Cannot be switched off |
| *Withdrawal from the contract cancelled* (`return_withdrawal_cancelled`) | the same addresses | the customer or the shop cancels a withdrawal; the text says which. Cannot be switched off |
| *Message on a return or complaint* (`return_comment_added`) | the customer who filed the case | an operator posts a customer-visible comment with *Notify customer by e-mail* |
| *Return or complaint status changed* (`return_status_entered`) | the customer who filed the case | the case enters a status marked *E-mail customer on entry* |
| *Return or complaint settled* (`return_settled`) | the customer who filed the case | the case is settled |

**The language.** A message to the customer or the guest who filed the case is written in:

- **a case with an order** — the language the order was placed in (see *The language of an order*
  in the Orders documentation);
- **a customer's complaint without an order** — the language on their account, when the case's
  sales channel offers it, else the channel's default language;
- **a guest's complaint** — the language of the page the guest asked for the link on, which the
  case keeps. A guest's case filed before this was recorded uses the channel's default language.

The shop's own copy (*New return or complaint*) is always in the channel's default language.

- **New-case recipients** — the setting `returns.new_case_recipients` on
  **Settings → Returns**, globally or per sales channel (a channel's list
  replaces the global one). Up to 10 addresses are used. An entry that is not an
  e-mail address is skipped when the e-mail is sent and reported in the log as
  `invalid_recipient`; the other addresses still receive it. While no address is
  configured for a channel, the **Returns → Workflow** page shows a warning that
  links to the setting.
- **Confirmation** — goes to the account that filed the case, also when the
  order was placed by a colleague.
- **Comments** — a new comment is internal until the operator ticks *Visible to
  customer*. *Notify customer by e-mail* is available only for a visible comment,
  and the API refuses it on an internal one (422 `VALIDATION_FAILED`, detail
  `notify_requires_customer_visible`). A comment posted with it shows *E-mail
  requested* in the thread. Comments posted before this release are never sent.
- **Status e-mails** — mark a status *E-mail customer on entry* in the
  **E-mail customer on entry** column of **Returns → Workflow**. The e-mail is sent
  when an operator or the platform (for example, receiving a return shipment)
  moves a case into that status; never when the customer moves it themselves
  (cancelling their case), and never when a case is filed — the confirmation covers
  that, so marking the initial status only acts on a later transition into it.
  Marking a status sends nothing for the cases already in it. *Authorized* and
  *Rejected* cannot be marked: they send their own e-mail, so a customer gets one
  e-mail per transition.
- **Settlement** (issue #3284) — settling a case always sends one e-mail that says
  how: the refund or the credit, what lowered the amount to pay for an order nobody
  has paid, what lowered a debt on a credit limit and what is
  left to be paid out, a replacement, a repair, or a settlement outside the shop,
  and what was withheld in total. A credit for an organization without a credit
  limit is not promised: the e-mail and the buyer's page say that the shop settles
  it with the customer. It replaces the status e-mail of that transition,
  whether or not the status is marked. It never says that a transfer was made, and
  never carries the internal note. Moving a case to *Resolved* without settling it
  follows the status's mark, as any other move.
- **Return or complaint** — *Return or complaint authorized* and *Return or complaint
  rejected* name what the customer filed. Their texts choose the wording with
  `{{if isReturn}}…{{/if}}` and `{{if isComplaint}}…{{/if}}`; a text you saved yourself
  stays as you wrote it.
- **Language of the values** — the kind (*Return* / *Complaint*) is read from this
  module's translations in the primary language of the e-mail while it is enabled on the
  Languages screen, so your translation from the Translations screen applies;
  otherwise it is English. A status is named in the e-mail's language, then by a
  name stored for the same primary language, then by its default name, then by
  its English name.
- **Links** — a link in an e-mail to a customer or a guest opens the shop of the case's own
  sales channel: its **Storefront URL** (`sales_channels.storefront_url`), or
  `STOREFRONT_BASE_URL` when the channel has none or the value is not an http(s) address. The page opens in the
  language of the e-mail. The e-mails about a customer's case have a button to the
  case, and the shop's own copy has one to the case in the admin panel while
  `ADMIN_BASE_URL` is set. A text you saved yourself stays as you wrote it.
- **Admin bell** — every active administrator who may view returns
  (`returns:read`) gets one bell entry per new case, naming its kind, reference and
  filing date and linking to it. The entry names no customer or organization.
  While **Admin notifications** is switched off no entry is recorded and nothing
  else changes.
- **Guests** — a case filed by a guest (see *Complaints from guests*) gets its own
  e-mails, sent to the verified address and carrying the case's private tracking
  link instead of a link into an account:

  | E-mail | When |
  | --- | --- |
  | *Confirm the e-mail address of a guest complaint* (`return_guest_verification`) | a guest asks for a link to the complaint form |
  | *Complaint received (to a guest)* (`return_guest_submitted`) | a guest files a case |
  | *Message on a complaint (to a guest)* (`return_guest_comment_added`) | an operator posts a visible comment with *Notify customer by e-mail* |
  | *Complaint status changed (to a guest)* (`return_guest_status_entered`) | the case enters a status marked *E-mail customer on entry* |
  | *Complaint settled (to a guest)* (`return_guest_settled`) | the case is settled: replaced, repaired or settled outside the shop |
  | *Complaint authorized (to a guest)* (`return_guest_authorized`) | the case is authorized |
  | *Complaint rejected (to a guest)* (`return_guest_rejected`) | the case is rejected, with the reason |
  | *New tracking link for a complaint (to a guest)* (`return_guest_link_reissued`) | an operator sends a new tracking link |

  The verification and the confirmation **cannot be switched off**: the first is the only
  way a guest can start a complaint, the second the guest's only lasting way back to
  the case. So a guest's confirmation goes out even while `return_submitted` is off for
  account holders. The others follow the same switches as their account versions. The
  *New return or complaint* e-mail to the shop names a guest as `{name} (guest)` and
  no organization; the bell entry for a guest case goes only to administrators who may
  see guest cases. Once a guest's personal data is erased, nothing more is sent to them.
  The link in each of these e-mails is a button, and the plain text part gives its bare
  address. A text an operator saved is not changed: add a button to it, with
  `{{var trackingUrl}}` as its address (`{{var verifyUrl}}` in the verification).
- **Delivery** — the e-mails and the bell entries are sent from the
  `returns-notifications` queue after the action that triggered them was saved, so
  they never slow down, fail or undo it. A failed send is retried; a message that
  went out is not sent again. An e-mail that is not sent — switched off, no
  recipient, no mail server — is recorded with its reason in the log.

## Who authorized a case

Entering *Authorized* — through **Authorize**, the status buttons on the case, or
the bulk action on the list — assigns the RMA number, records the time and records
the administrator who did it. The case detail shows it on the *Case* card as
`{time} by {name}`; the list has a non-sortable **Authorized by** column, and the
CSV export carries `reference` and `authorizedBy`.

- An administrator whose account no longer exists is shown as *former
  administrator*.
- Cases authorized before this release were filled in from the audit log when the
  release was installed. Where the audit log names nobody, the authorizer is shown
  as *unknown*.

## Complaints without a platform order

A shop can accept complaints about goods the customer bought elsewhere — in a
physical store, from a distributor, on another marketplace. Switch on
**Complaints without a platform order** (`returns.off_platform_complaints_enabled`)
on **Settings → Returns**, globally or per sales channel. It is off by default.

- **On the storefront** — *Start a return or complaint* offers, above the list of
  orders, *Bought it somewhere else? File a complaint without an order*. A customer
  with no orders gets it as the main action. The form asks for the product (up to
  five, each with a quantity, reason and description, optionally a serial number, and
  its own defect photos); the customer adds and removes products on the form. The
  product does not have to be in the catalogue — a product no longer sold is filed by
  its model name. The product field searches the shop's catalogue and also takes a typed
  model name: a product chosen from the suggestions is checked against the sales
  channel and its name copied to the case; without JavaScript the field takes the
  model name only. A chosen product the channel does not sell is refused on that
  line, with the name kept for resubmitting as a typed model. The form also asks for
  the purchase date, an optional receipt or invoice number, the proof of purchase and
  other documents, the contact details and the address the
  product should go back to. Contact and address are prefilled from the account and
  its delivery address; changing them on the form changes neither. The form works
  without JavaScript.
- **Proof of purchase** — with **Proof of purchase required**
  (`returns.proof_of_purchase_required`) a complaint without an order is accepted
  only with a file typed *Proof of purchase*. It has no effect on order cases.
- **Switching it off** — new complaints without an order are refused
  (`403 RETURN_OFF_PLATFORM_DISABLED`); the ones already filed stay and are
  handled as before.
- **The case** — it is always a complaint, with no order and no amounts. The admin
  list marks it *Bought elsewhere* and can filter by **Origin**; the detail shows the
  purchase, the contact and the return address as the customer gave them.
- **Submitting twice** — the form carries a submission key, so submitting it again
  (a double click, the browser's back button) returns the case already filed. The key
  stays with the answers while the form comes back after an error, so a customer who sends
  it again because the answer was lost gets that case too, with its files. The page says
  that the case had been filed before and shows it as it was sent the first time; a
  change made in the form since is not added to it. A form opened afresh is a new case.
  The same holds for a guest's complaint and for a return or complaint about an order.

## Complaints from guests

A shop that accepts complaints without a platform order can also accept them from
people **with no customer account** — someone who bought the product in a physical store
or from a distributor and has never registered. Switch on **Complaints from guests**
(`returns.guest_complaints_enabled`) on **Settings → Returns**, globally or per sales
channel. It is off by default, and it takes effect only while **Complaints without a
platform order** is on for the same channel: with that off, no guest option appears
anywhere and a guest submission is refused (`403 RETURN_GUEST_COMPLAINTS_DISABLED`).

- **On the storefront** — a signed-out visitor who opens the returns area or the
  *bought elsewhere* form is offered *Sign in* (which brings them back to the same page)
  or *Continue without an account*. With the setting off they are sent to sign in, as
  before.
- **Confirming the e-mail address** — the guest enters an e-mail address and gets a
  one-time link, valid for 60 minutes. The page answers in the same words whatever the
  address, so it never reveals whether an address has an account; when it has one, the
  e-mail itself (seen only by the address's owner) adds that complaints filed after
  signing in appear in the account. A newer link replaces the previous one. Requests are
  limited per address and per client, without saying so to the visitor. Opening the
  link shows a *Continue* page; only the click redeems the link, so an e-mail scanner
  that opens links cannot use it up.
- **The guest session** — the click starts a guest session of 24 hours on that sales
  channel, held in a browser cookie. A link that no longer works shows a page offering a
  new one, with the address filled in only when the same browser asked for the link;
  while the browser still holds a live guest session it simply continues to the form.
- **The form** — the *bought elsewhere* form, with its rules unchanged: products, purchase
  data, proof of purchase, clauses and files. The e-mail address is the verified one and
  cannot be changed; name, phone and return address are typed by the guest, nothing is
  prefilled. A guest files complaints only — never a return, and never against a platform
  order. Up to 5 cases per session and 10 per address in 24 hours.
- **The case** — it has **no customer account and no organization**, and it is never
  attached to an account, even when its e-mail address matches one or the guest is
  signed in while filing. A customer whose address it carries does not see it in their
  account.
- **The tracking link** — the success page and every e-mail to the guest carry a private
  link to a page showing the case: its status, the rejection reason if any, the products,
  the purchase, the contact details and address as given, the visible comments and the
  files. **Anyone holding the link can see the case**, and the page says so. While the case
  is open the guest replies and adds files there (up to 20 comments per case in 24 hours);
  once it is closed the page is read-only. The link stops working **90 days after the case
  closes**, when the guest's data is erased, or when it is replaced; a link that does not
  work shows one neutral page that does not say whether the case exists.
- **Sending a new tracking link** — on the case page, *Guest data → Send a new tracking
  link* (with `returns:write`) sends a new link to the verified address and stops the
  old one at once. Use it
  when a guest has lost the link or shared it by mistake. Changing the platform's session
  secret (`SESSION_COOKIE_SECRET`) voids every guest link at once; send new links to the
  guests whose cases are still open.
- **Who sees guest cases** — only administrators who may see every organization's cases.
  An administrator restricted to some organizations, and a sales representative, do not
  find guest cases in the list, its counts, the search, the export or the saved views, and
  opening one by its address answers *not found*. In the list a guest case is marked
  *Guest*, and the **Origin** filter offers *Bought elsewhere – guest* and *Bought
  elsewhere – customer* beside *Platform order* and *Bought elsewhere*. The search finds guest cases by the exact
  contact e-mail address. The CSV export carries a `guest` column. On the case page the
  contact card shows *Verified e-mail*, how long the tracking link is valid and when the
  personal data will be erased; a guest's comments are labelled *Guest*.
- **Settling** — like any complaint without a platform order: *Replacement*, *Repair* or
  *Settled outside the platform* (see *Settling an off-platform case*).

### Erasing a guest's personal data

A guest has no account to delete, so the platform erases the guest's contact details,
return address and files from the case a set time after it **closes** — after it enters a
final status (*Closed*, *Rejected* or *Cancelled*). The period is **Guest data retention
(days)** (`returns.guest_data_retention_days`), 90 by default; a value below 30 is read as
30 and above 3650 as 3650. The products, purchase data, statuses, comments and the
resolution stay for the shop's records, without the reason an operator gave for an
amount withheld on a line; the case shows when its data was erased, and its
tracking link stops working.

- **Close settled cases.** The period runs from closing, not from settling: a case left
  in *Resolved* keeps the guest's data indefinitely. Reopening a closed case postpones the
  erasure to the period after it next closes.
- **On request** — when a guest asks for their data to be erased earlier, find their
  cases by searching the list for the e-mail address, then choose *Guest data → Erase
  personal data* on each and confirm. It works in any status, cannot be undone, and no
  further e-mail is sent to the guest. It needs the permission **Erase personal data of
  guest returns and complaints** (`returns:erase_personal_data`, which requires
  `returns:read`); grant it under **Admin roles** to whoever handles data-subject
  requests.
- **Module switched off** — an erasure that falls due while `returns` is off is postponed
  to the first daily `returns-maintenance` pass after the module is back on; see *Personal
  data in a switched-off module* in the *Module lifecycle* guide.
- **Anonymising a customer account does not touch guest cases** that carry the same
  e-mail address: they are not that account's. Erase them separately, as above.
- **Verification records** — the addresses entered on the storefront are deleted 7 days
  after they were requested, whether or not a case was filed.
- **Deployment rules** — a rule that refuses every write for a while, written as a `'*'`
  or prefix `admit` command middleware, stops neither the sweep nor an erasure on request.
  Only a rule that names `return_case.guest_data.erase` exactly can hold it, for example
  under a legal hold; the sweep then fails on every pass and the data stays until the rule
  lets it through.

## Attachments

A customer attaches files to a case: photos, a proof of purchase and other
documents. JPEG, PNG, WebP or PDF, up to 10 MB each, up to 30 MB per submission
and 10 files per case. The type is checked from the file's content, not its name.

- **Uploading** — a file is uploaded first (`POST /api/v1/returns/uploads`) and
  then filed with the case (`attachments: [{ uploadId }]`); a file uploaded and
  never filed is deleted after 24 hours. After filing, the customer adds files on
  the case page (`POST /api/v1/returns/:id/attachments`). A refused file is answered
  `422 RETURN_ATTACHMENT_REJECTED` with the reason.
- **A file of one product** — a defect photo can belong to one line of the case:
  send `attachments: [{ uploadId, line }]`, where `line` is the line's position in
  the request's `lines` (from 0), or `returnCaseItemId` with a file added later. A
  line the case does not have is refused with the reason `unknown_line`. A file
  without a line belongs to the whole case; the administration case page shows a
  line's files beside that product and the rest under *Attachments*.
- **Who sees them** — the files are stored privately: only the customer who filed
  the case, a colleague who may see the Organization's cases, and administrators
  holding `returns:read` download them. They are served for download, never
  rendered in the shop's own pages.
- **A guest's files** — a guest uploads files within the guest session before filing,
  and through the tracking link afterwards, with the same types and limits. Only the
  tracking link of that case and the administrators who may see guest cases download
  them; a file uploaded in one guest session cannot be filed by another session or by a
  customer. A guest's files are erased with the guest's personal data.
- **Changed in this release** — `attachmentAssetIds` on `POST /api/v1/returns` and
  the JSON `{ assetId }` body on `POST /api/v1/returns/:id/attachments` are gone:
  upload the file, then send `attachments: [{ uploadId }]`, or post the file as
  multipart to `/:id/attachments`. The old calls linked any asset id without
  checking it and nothing displayed the link. Attachments recorded the old way stay
  in the database, typed *Other*, but are not listed on the case and cannot be
  downloaded.

## Clauses

**Returns → Terms** (also in the command palette) holds the clauses the returns form shows: a label, a text and
optionally a link to the full terms, per language, for returns, complaints or both,
on every sales channel or one. A clause is either *Must be accepted* — the customer
ticks it, and the case is refused without it — or *Information only*.

- A case stores the clauses shown with it, in the language shown, with the time
  they were accepted; the admin detail shows them under *Terms shown*.
- Changing a clause's text or link starts a new revision. A customer who submits
  while the terms changed is asked to read and accept them again
  (`422 RETURN_CLAUSES_NOT_ACCEPTED`).
- The editor has a tab for every language enabled on the Languages screen, and for
  any other language the clause already holds.
- The label and the text are required in the default language. The customer sees
  them together in the language of the page — any language enabled on the
  Languages screen — then in a language stored for the same primary language, then
  in English, then in the first language that has both. The case records the
  language they were shown in — English when the clause has no text in the page's
  language.

## Settling an off-platform case

A complaint without a platform order has no payment to refund and no invoice to
correct. **Settle** offers *Replacement*, *Repair* and *Settled outside the
platform* — the last for a complaint the shop resolved some other way (a refund in
store, a voucher). It needs a note saying how, which only staff see. Refund, store
credit and a corrective invoice are refused
(`422 RETURN_RESOLUTION_UNAVAILABLE_OFF_PLATFORM`). *Settled outside the platform*
moves the case to *Resolved* from any open status.

## Erasing personal data

When a customer account is anonymised, its cases keep their lines, purchase data
and comments, and lose the contact details, the comment sent with a withdrawal, the return address, the account number of a refund (except where a transfer can still follow; see *The account of the refund*), every file, the
reason an operator gave for an amount withheld on a line, the notes an operator wrote
about a withdrawal (how it was received, why it was taken out of the refund deadline, and the
evidence of the consumer's consent; the dates, who and what was agreed stay), the reason
of a return marked as a consumer's withdrawal, and the reason given when
stating what became of an unconfirmed refund. That last one is kept by `payments`: if it
is switched off at that moment, the daily `returns-maintenance` pass clears the reason
once it is back on, and does the same for one stated after the erasure. The audit log
records it as `payment.erase_refund_statement_reason`. A debit note already
issued keeps its own copy of the reason for a withheld amount: it is an accounting document. A
case shows when this happened. If `returns` was switched off at that moment, the
daily `returns-maintenance` pass catches up once it is back on (see *Personal data in a
switched-off module* in the *Module lifecycle* guide). Guest cases carrying
the same e-mail address are not the account's and are not touched; see *Erasing a
guest's personal data*.

A deployment rule that refuses every write for a while — a maintenance switch, a
read-only weekend, written as a `'*'` or prefix `admit` command middleware — does
not stop this erasure. Only a rule that names `return_case.erase_personal_data`
exactly can hold it, for example under a legal hold; the data then stays until the
rule lets it through.

## Demo reset {#demo-reset}

`demo reset` deletes the demo organization's return cases with their attachments, and also
the demo organization's unclaimed uploads (files sent but never attached to a case). The
rows go inside the reset's transaction. The files they point at are removed from object
storage after the reset has committed, so a reset that is refused removes no file.

The report names the files on the line for the return cases, and says at the end what
became of them. For example:

```text
return cases of the demo organisation; 3 attachment files to remove from storage: local returns/<organizationId>/ 2 (1 unclaimed upload), local returns/guest/ 1

Files in storage:
  returns — 2 removed, 1 left
      left: local returns/guest/<attachmentId> — <reason>
```

A file is left when the storage cannot be reached, or when returns or the media library is
switched off. The reset itself has still succeeded. Its report is then the only record of
the file: running the reset again does not find it, because its row is gone. Remove it by
hand, in the backend and under the key the line names:

- `local` — under the media library's base directory (setting `assets.local.base_dir`).
- `s3` — in the bucket set in `assets.s3.bucket`.
- `gcs` — in the bucket set in `assets.gcs.bucket`.

The settings `assets.s3.prefix` and `assets.gcs.prefix` are not applied to these keys.
Files left by resets of earlier releases stay where they are; the reports of those resets
name their prefixes. `returns/guest/` also holds the files of real guests' cases, so delete
from it only the files that no row of `return_case_attachments` still names.

## Key behaviours

- **Eligibility & free-return window** — a case is allowed once the order
  reaches its fulfilment-completing status; the free-return window
  (`returns.free_return_days`, default **14**, the statutory withdrawal period
  of Directive 2011/83 art. 9) is counted from that moment; a return filed
  inside it is the shop's to send back (see *Where the goods go back, and who
  pays* below). The moment is the order's completion as
  `orders` records it (`orders.completed_at`), which a later edit of the order
  does not move; in earlier releases it was the order's last edit. See *Counting the
  windows* below.
- **RMA numbering** — `${prefix}${sequence}${suffix}` from
  `returns.rma_number_prefix` / `returns.rma_number_suffix`, assigned on
  authorization, unique and never reused.
- **Partial / repeat returns** — per-line quantity up to the remaining
  returnable amount, excluding quantities already covered by non-rejected /
  non-cancelled cases. A consumer's withdrawal may also name units a complaint
  left with the customer: see
  [Withdrawals and complaints](./consumer-withdrawals.md#complaints).
- **The refund on the lists** (issue #3800) — until a case is settled, the buyer's
  *Returns* and the admin's list show what it is expected to refund: its lines and, for a
  withdrawal from the whole order, the delivery and the payment surcharge, marked
  *(expected)*. A dash stands where there is no amount: a case that ended without a
  settlement, or one that refunds nothing. A case of an order with no recorded payment says so
  instead of an amount (`nothingOwed`, issue #3889), unless the order is owed on a credit limit or another
  of its cases already paid a refund out. Once settled, the lists show what was
  given back. A settlement that paid out nothing says what it lowered instead: the amount to pay
  for the order, or a debt on a credit limit. When it did both, the lists show only what was given
  back (`refundLowered`). The CSV export leaves `totalRefundAmount` empty until the settlement;
  after it the column holds the whole settled amount. In the API, `resolutionType` is `null` and `expectedRefundAmount`
  carries the amount; `totalRefundAmount` is 0 until then.
- **The buyer's case** (issue #3800) — each product has the reason the buyer chose, in
  their language, the serial number and the description they gave. Under the lines stands the
  total, before the settlement the expected one. A line of a return that an earlier complaint
  lowered says by how much and names the complaint (`earlierComplaints`).
- **Settlement** — per-line refund defaults to the amount paid for the returned
  quantity and may never exceed it. For an order placed under the per-rate VAT
  method that amount is the drop in the value of the goods the buyer keeps: what
  was left paid less what the kept goods are worth after the return (VAT per
  rate on the kept nets, less the discount they carry), so it can differ by a
  cent from the returned units' own value and the order's returns together still
  refund exactly what was paid. A discount is taken off the line it was given on:
  a line paid in full is refunded in full, a free one refunds nothing, and a
  coupon on the whole order counts on each line in proportion to the units that
  come back. On an order placed before discounts were on the order lines, which
  products a discount came from is not on record, so a return keeps sharing the
  order's discount by value. Resolutions: refund (money), credit (tops up
  the organization's `credit_limits` grant), replacement, or repair; a consumer
  withdrawal settles as a refund unless the consumer's consent to another
  resolution is on record (see *Consumer withdrawal*). For an order bought on a
  credit limit and not marked as paid, a credit or a refund first lowers what is
  owed for the order. Only what the return is worth above that is paid out, or
  raises the limit. The form shows both amounts (see [The sum before you settle](#settlement-sum)),
  offers no payment method when nothing is paid out, and never the credit limit
  itself, and the buyer's page says the same once the case is settled. When the
  order is paid for between the decision and the payout, nothing moves: the
  settlement is refused with `RETURN_PAYOUT_MISMATCH` and the operator decides
  again with the new amounts.
  Money withheld stays owed. A refund of an order that is not paid asks what
  becomes of the money (see [An order with no recorded payment](#order-not-paid)). While
  `credit_limits` is switched off, neither resolution is possible: switch it on, or
  mark the order as paid if it was (see *Credit limits*). A corrective
  invoice (`invoices` kind `correction`) is requested for money/credit settlements.
  An order that was never invoiced has no VAT document to correct, so none is
  issued: the settlement succeeds, the refund is recorded on the return case and
  the payment record, and the result states `correctiveInvoice: { issued: false,
  reason: "order_not_invoiced" }`. The correction is not dropped: it waits for
  the order's first VAT invoice, a return's as a complaint's (issue #2787). That
  invoice documents the sale as delivered, every line at its ordered quantity,
  and the correction of each return settled before it is issued straight after
  it, one per return case; until then the case shows its corrective invoice as
  waiting. Before the invoice the correction is mandatory: the settlement shows
  *Create corrective invoice* ticked and disabled, with a hint saying why. See
  *The corrective invoice after a VAT invoice* below for a settlement after it. The
  correction's line names the return and the calendar day it was settled in the
  shop's time zone. What was withheld — the effective default less the
  approved amount — is a fee or damages, as the operator declares it on the
  line (see *Fee or damages withheld on a return line*). When
  a line came back in full before the invoice after a complaint on it, the
  return case that completes the line carries the complaint money in the same
  correction, and the complaint gets none of its own for that line; its case
  shows the correction as issued with that document. On an order that was
  invoiced, a return's correction credits the returned goods and leaves on the
  invoice the VAT per rate on the nets the buyer kept. Where the invoice has the
  discount on its lines, the goods are credited at the approved amount. Where it
  has it on a line of its own, at 0 %, the returned goods carry
  their whole share of the order discount back, whatever amount was approved:
  the correction credits the goods at the approved amount plus that share and
  the share on the discount line, so a fee withheld stays at the goods' VAT
  rate, as on an invoice issued after the return; damages are credited with
  the goods.
- **A complaint refund is a price reduction** — a complaint settled with a
  refund or a credit leaves the goods with the buyer, so on an invoiced order
  its correction credits the approved amount at the line's VAT rate as a price
  reduction: quantity 0, no share of the order discount, and no effect on the
  quantity a later return of the line is credited from. A complaint resolved by
  replacement or repair issues no correction. The correction's line names the
  case and the calendar day the complaint was settled in the shop's
  time zone. A complaint settled with a refund
  or a credit before the order was invoiced, whether or not the money has been
  paid out yet, gets the same correction, issued straight after the order's
  first VAT invoice, which charges the goods at full value; until then the case
  shows its corrective invoice as waiting for the invoice. For such a complaint
  the correction is mandatory: the settlement shows *Create corrective invoice*
  ticked and disabled, with a hint saying why. A proforma issued
  before that shows the complaint as a price reduction of the line at its VAT
  rate (quantity 0, no discount), netted against what a return of the same line
  withheld (see *Invoices*). A correction that cannot be issued after the
  invoice leaves the invoice issued and shows as failed on the case. An
  operator with `returns:write` issues a waiting or failed correction with
  *Issue corrective invoice*; while the order has no VAT invoice the case says
  so and goes on waiting, and a correction is never issued twice for one case.
  A complaint settled with money before the order's first VAT invoice under
  0.115.0, whose case says no corrective invoice was due, is treated the same
  way as a waiting one: corrected after the order's first VAT invoice, or from
  the case when the order already has it. On an order not invoiced yet, a
  return settled before 0.117.0 with that answer, and a case whose correction
  the operator switched off, are shown waiting and corrected after the first
  invoice; on an order invoiced before 0.117.0 they are final. A complaint on a
  line a return took off an invoice issued before 0.117.0 cannot be corrected by
  the platform: *Issue corrective invoice* refuses it with
  `409 RETURN_CORRECTION_MANUAL_REQUIRED`, for a manual correction. A case
  with a refund but no product line and no charge refunded — which no filing
  path creates, only rows written past the API — is never issued a correction
  that would credit nothing: its outcome is recorded failed with
  `RETURN_CORRECTION_NO_LINES`, and *Issue corrective invoice* issues it once
  the case is repaired.
- **The default refund is recomputed at settlement** — the figure a case shows
  when it is opened is provisional. The settlement recomputes it, one
  settlement of an order at a time, from the cases settled by then. Only a
  return settled with a refund or a credit takes goods off what the buyer
  keeps; a rejected, replaced or repaired case and every complaint take nothing
  off. So the figure can move by a cent or two when cases are settled in a
  different order from the one they were opened in, or after an earlier case
  was rejected. The settlement form shows the recomputed figure. An approved
  amount equal to a default the case showed settles at the recomputed default,
  a lower amount is kept as typed, and a higher one is refused with
  `422 RETURN_REFUND_EXCEEDS_PAID` with nothing written:
  reload the form and confirm. The `return.settled` audit entry names the
  lines whose default moved (`recomputedDefaultItemIds`), not the amounts.
- **No line refunds more than it was paid** — a complaint refund counts against
  the line it names, and the unabsorbed part of it counts against what is left
  paid for the order: once a return of the line has been cut by the complaint,
  that amount is not counted twice. A later
  return of that line still gets its full default, until the line's refunds,
  the complaint included, reach what the line was paid; from then on the
  case shows, and the settlement form offers, at most what is left of it, and
  the audit entry names the line the bound held (`ceilingBoundItemIds`). The platform cannot tell which unit came
  back, so the settlement form of a return names, under the product, each earlier
  complaint that paid money back on the same line, with the amount and a link: if the
  defective unit the complaint compensated is the one coming back, lower the
  amount by hand. On a consumer's withdrawal the proposed amount already leaves
  the price reductions out.
- **A consumer's withdrawal refunds the delivery and the payment surcharge**
  (Directive 2011/83/EU art. 13(1), Polish Consumer Rights Act art. 32 ust. 1).
  The case that brings back the last returned unit of a B2C order (the order's
  organization is a personal one) refunds the order's delivery cost and payment
  surcharge as well as the goods. All of these must hold:
  - the case is a return, not a complaint;
  - with this case, every unit of every order line has come back in a return
    settled with a refund or a credit. An order with a line that could not be
    returned can never be withdrawn in full, so it never refunds them. On a
    consumer's withdrawal a unit a complaint refunded in full counts as back;
  - the case is settled as a refund or a credit. A replacement or a repair
    refunds neither charge, and an amount above 0 sent for one is refused.

  A partial withdrawal refunds neither charge, and the settlement form does not
  offer them. The settlement form shows a *Delivery cost* row and a *Payment
  surcharge* row, each with what was paid as its maximum. The row is filled in
  with the full amount when the case was opened within the withdrawal window:
  14 days from the order's completion, or the channel's
  `returns.free_return_days` when that is longer. A channel set to `0` still
  has the 14 days. Outside the window the row starts at 0 and you may raise it
  to what was paid. Lower the delivery to the price of the cheapest standard
  delivery when the customer chose a more expensive one (art. 13(2)). An amount
  above what was paid is refused with `422 RETURN_REFUND_EXCEEDS_PAID`
  (`details.code` `delivery` or `surcharge`). Through the API, `deliveryRefundAmount` and
  `surchargeRefundAmount` work differently from the line amounts. When you
  leave one out, it settles at the default recomputed at settlement. When you
  send one, it settles at exactly that amount, `0` included, as long as it is
  not above the maximum. A figure the case showed when it was opened can be
  above the maximum by then, and is refused. The settlement form sends only an
  amount you changed. The case's `totalRefundAmount` then includes the
  charges, so it is more than the sum of the lines. The case detail reports
  them as `chargeRefunds`, and the `return.settled` audit entry names the
  charges that were refunded (`refundedCharges`), not the amounts. A business customer's
  return and every complaint are unchanged.

  On an invoiced order, the correction credits the delivery and the surcharge on
  lines of their own, at the VAT rates the invoice charged them at.
  When everything came back and was refunded, the invoice nets to zero. On an
  order not invoiced yet, the invoice issued later charges the delivery and the
  surcharge in full, and the withdrawal's correction issued straight after it
  credits them the same way (issue #2787). So a premium delivery reduced to the
  standard price leaves the difference on the invoice.

  Cases settled before this behaviour existed are not changed. To find B2C
  orders that were returned in full without a delivery refund, see the upgrade
  guide.
- **A switched-off payment gateway refuses the settlement**.
  Money resolutions on a gateway-paid order call the PSP module that took the
  payment; when an operator has that module switched off — or the deployment
  does not offer it — the settlement answers `503 MODULE_DISABLED` naming the
  module, with `Retry-After`. Nothing moves: the case keeps its status, no
  `refunds` row is written, no corrective invoice is issued and no customer
  e-mail goes out. Switching the module back on is the whole remedy. This is
  distinct from a deployment that has **no** PSP refund integration at all,
  which still settles as `pending_manual` for a person to pay out by hand —
  there is nothing there to switch on.
- **Saved views on the Returns list** — the *Saved views* control above the
  list stores its status, kind and RMA-number filters and its sort (the list
  has no column picker), privately or shared with every admin who can open the
  list. The four `list-views` routes are gated by `returns:read` and follow the
  same rules as the order, product and quote request lists' saved views: names
  are trimmed, 1–160 characters, without control or format characters; one
  admin cannot hold two views whose names differ only by case or surrounding
  spaces (`409 RETURN_SAVED_VIEW_NAME_TAKEN`); `filters` is capped at 8 KB,
  `visibleColumns` at 64 entries of 64 characters and `sort.field` at 64
  characters; `shared` and `sort` are required on create. Another admin's
  private view and an id that is not a UUID both answer `404`; a shared view
  is changed or deleted by its owner or by an admin whose access is not
  restricted to a set of organizations (`403` otherwise). List items carry
  `ownedByCaller` and `canModify`, and `DELETE` answers `{ data: { deleted:
  <id> } }`. Views saved before these rules keep their names as stored —
  including blank names and duplicates — until their owner renames or deletes
  them; a change that leaves the name alone is never refused for it.

## A parcel refused and never delivered {#parcel-refused}

A buyer who refuses a parcel at the door never takes delivery of the goods, and
the order's invoice must not document a sale that did not happen. Since 0.117.0
(issue #2787) a return case records that.

- **Marking it.** On the case page an operator with `returns:write` switches on
  *Parcel refused — never delivered* in the *Case* card, before the case is
  settled. The switch saves at once and says so beside itself, and the case's
  header shows *Parcel refused* while the mark is on. Switching it off works
  the same way. The admin read carries the mark as `deliveryRefused`; the
  storefront's read of the case does not.
- **Only a return of a platform order.** A complaint never offers it, and the
  route refuses one with `422 VALIDATION_FAILED`, `details.code`
  `delivery_refused_not_a_return`.
- **Fixed at settlement.** Once the case is settled the mark is shown as a fact
  and cannot change: `409 INVALID_TRANSITION`, `details.code`
  `delivery_refused_frozen`. A case in a terminal status is closed to it too
  (`details.code` `delivery_refused_closed`). Without `returns:write` it is read-only.
- **Before the order's first VAT invoice** the invoice leaves the refused
  quantities off, with the discount they carried and the delivery and
  surcharge the refusal refunded, and no corrective invoice is issued for them,
  whatever *Create corrective invoice* says. The case's correction is *not due*
  and stays so; *Issue corrective invoice* is not offered. Its refund is not
  held back for a correction. An order whose every parcel was refused is not
  invoiced.
- **Only damages may be withheld.** A refused parcel was never delivered, so
  there is no supply to charge a fee with VAT on. What is withheld
  on a refused parcel's line is damages for not taking delivery, documented on
  a debit note (see *Fee or damages withheld on a return line*); the settlement
  offers only *Damages* for it, and says why. Settling a marked case below a
  line's default as a fee, or without a kind, is refused with
  `422 VALIDATION_FAILED`, `details.code` `delivery_refused_withheld`, the
  line's `returnCaseItemId` and `allowedKinds: ["damages"]`, before any money
  moves.
- **After the order's first VAT invoice** the goods are on it, so the refusal is
  corrected like any return, and the correction is mandatory: goods never
  delivered cannot stay on the invoice. The settlement shows *Create corrective
  invoice* ticked and disabled, with a hint saying why, and refuses a request to
  switch it off, as every settlement after a VAT invoice the platform issued
  does (see *The corrective invoice after a VAT invoice*). The correction's line
  names it: *Delivery refused (return RMA-… of 2026-12-12): product* on an
  English invoice, and the Polish equivalent on a Polish one, the date being
  the day the case was settled in the shop's time zone.

## Fee or damages withheld on a return line {#fee-or-damages}

When an operator approves a return line below its default refund, the amount
withheld is either part of the sale or a charge outside it, and the two are
documented differently. Since 0.117.0 (issue #2787) the operator says which, per
line, at settlement:

- **Fee** — *Fee / part of the sale (with VAT)*: a charge for the return, such
  as opened packaging. It stays in the goods' value on the VAT invoice, at the
  line's VAT rate, and the corrective invoice's line names it, gross, with the
  operator's reason: *…; potrącono 5,00 PLN brutto: Opened packaging): product*.
  No other document is issued.
- **Damages** — *Damages / contractual penalty (debit note, outside VAT)*:
  compensation for a loss, such as a damaged item or a parcel the buyer refused.
  It is outside VAT, so the corrective invoice credits the returned goods in
  full, and a **debit note** issued by the `invoices` module documents the
  amount, settled by set-off against the refund. The note names the case, the
  order and, when there is one, the VAT invoice and the corrective invoice. It
  is printed in Polish, as invoices are: its line reads
  *Odszkodowanie (reason) — zwrot RMA-…: product*, and on a refused parcel
  *Odszkodowanie za nieodebranie przesyłki — zwrot RMA-…: product* (damages
  for not taking delivery), which does not print the operator's reason.

What the screen and the API ask for:

- **A reason on every reduced line.** *Reason* is required, up to
  200 characters, whichever the kind, and its label says which document
  prints it: the corrective invoice's line for a fee, the debit note for
  damages; on a refused parcel it is kept on the case only; it is refused without one with
  `422 VALIDATION_FAILED`, `details.code` `deduction_reason_required` and the
  line's `returnCaseItemId`. The settlement sends `deductionKind` (`fee` or
  `damages`) and `deductionReason` on the line. No kind is a fee, as before
  0.117.0. Where both kinds are allowed the screen preselects neither, and
  each option says in one line what it does: a fee lowers the correction;
  damages credit the goods in full and issue a debit note. A refused
  parcel's one kind, *Damages*, is chosen already.
- **Only where something is withheld.** A kind on a line refunded at its
  default, or on a complaint's line, is refused with `details.code`
  `deduction_not_applicable`. The prefill
  (`GET /api/v1/admin/returns/:id/settlement`) names the kinds a return line
  allows in `allowedDeductionKinds`, `["damages"]` on a refused parcel.
- **Damages need the debit note.** When `invoices` is on, the note is checked
  before any money moves, with the correction: one that cannot be issued — the
  seller's company data missing, say — refuses the settlement. The note is
  issued after the refund and the correction. If it then fails, the settlement
  stands and the case shows the note as failed. When `invoices` is off the
  settlement warns, settles all the same, and records the note as *Not issued:
  invoices were off*.
- **A retry keeps the note's amounts.** A settlement whose last step failed is
  finished with what it decided, the damages included (see *A settlement started
  and not finished*). On a case an earlier version left behind, the note issued
  then decides: settled again with other damages, or with none, it is refused
  with `422 DEBIT_NOTE_AMOUNT_CHANGED` before anything is issued or refunded,
  and the case page says the issued note's number, its total and the amount on
  each line. Settle with those amounts (issue #2903).
- **Issuing it later.** On a case whose note failed or waited for `invoices`,
  an operator with `returns:write` chooses *Issue debit note* on the case page
  (`POST /api/v1/admin/returns/:id/debit-note`). It answers the note's id and
  number. While `invoices` is off it answers `503`; on a case whose note is
  issued, or that withheld no damages, `409 INVALID_TRANSITION` with
  `details.code` `debit_note_not_pending`. A note is never issued twice for one
  case.
- **On the case.** Each settled line that withheld an amount shows it with its
  kind and reason, and the case shows its debit note with its number; holders
  of `invoices:read` download it from there. The admin read carries
  `items[].deduction` and `debitNote`.
- **What the buyer sees** (issue #3284). The case page in the shop says how the
  case was settled: the refund or the credit, a replacement, a repair, or a
  settlement outside the shop; a guest's tracking page says the same. Each line
  that withheld an amount shows it with its kind and **the reason the operator
  typed**, also on cases settled earlier. Of a refused parcel it says only that the
  parcel was not collected: the typed reason stays with the shop. The page names
  the debit note, and links it and the corrective invoice for a buyer who may see
  the order. The internal note of a settlement is never sent to the shop's pages.

Damages are not money paid toward the order's VAT documents: the buyer paid
them and did not get them back, but the corrective invoice credits the goods in
full and the debit note settles the damages. The invoice therefore states paid
what the buyer paid less what was refunded less the damages (see *Invoices*).

A line settled before 0.117.0 stores no kind and no reason; it reads as a fee,
and its correction names the fee as it did then. A case settled before 0.117.0
gets no debit note.

### Terms and conditions

A debit note documents damages, or a contractual penalty, that the buyer owes
under the shop's terms; the platform does not create that claim. Before you
withhold damages — on a refused parcel above all — check that your terms and
conditions provide for them, and describe the deduction there as damages, or a
contractual penalty, for not taking delivery, never as a handling fee, a
restocking cost or a transport service, which would be a supply with VAT. An
example clause, in translation (not legal advice; have it checked for your
shop):

> In the event of the Buyer's unjustified refusal to take delivery of the
> parcel, the Seller is entitled to charge the Buyer a contractual penalty /
> liquidated damages of `[amount]` to redress the loss caused by the failure to
> perform the obligation to take delivery of the goods. This amount is set off
> against the amount to be refunded and is documented by a debit note.

## The corrective invoice after a VAT invoice {#corrective-invoice-after-invoice}

Since 0.117.0 (issue #2819), once the **platform issued** the order's VAT
invoice, every settlement that lowers its value issues a corrective invoice:
when an issued invoice's taxable amount goes down, art. 106j(1) of the Polish
VAT Act requires one. That covers a returned-goods refund, partial or full, a
complaint settled with a refund or a credit, and a refused parcel.

- **The form.** *Create corrective invoice* is ticked and disabled, with a hint
  saying the platform issued the order's VAT invoice.
- **The API.** `POST /api/v1/admin/returns/:id/settlement` with
  `createCorrectiveInvoice: false` and a refund or a credit is refused with
  `422 VALIDATION_FAILED`, `details.code` `corrective_invoice_required`, before
  any money moves. If the invoice is issued while the form is open, the page
  says so and fixes the option on. `GET …/settlement` answers
  `correctiveInvoiceRequired: true` and `correctiveInvoiceBasis`
  `platform_invoice`.
- **A VAT invoice issued elsewhere.** When the order's only VAT invoice was
  imported from an ERP, or `invoices` is off, the platform cannot correct it:
  the option stays the operator's (`correctiveInvoiceBasis`
  `issued_elsewhere`), and the hint says the corrective invoice is issued where
  the invoice was issued.
- **Unchanged.** A replacement or a repair moves no money and issues none.
  Before the order's first VAT invoice the correction follows that invoice
  (`correctiveInvoiceBasis` `awaiting_first_invoice`), and
  `createCorrectiveInvoice: false` is ignored rather than refused; a refused
  parcel before it needs none.
- **Earlier opt-outs.** A case settled before 0.117.0 whose correction was
  switched off keeps its `not_requested` outcome (*No corrective invoice was
  requested for this settlement.*): nothing migrates it, and no
  correction is issued for it. Review such cases on orders the platform
  invoiced with your accountant.

## A settlement started and not finished {#unfinished-settlement}

A settlement moves the money and issues the corrective invoice and the debit
note before it closes the case. If something fails in between — the database, the
process, the gateway's answer — the case stays open while the money may already
have gone out. Since issue #2903 a refund or credit settlement therefore stores
what it decided (`return_cases.settlement_decision`) right before the money
moves, after every check: the resolution, the payment method, the amount and the
deduction of each line, the charges, the total, whether a corrective invoice is
issued, and the day. Closing the case clears it.

- **It is only finished.** The case page shows the decision instead of the form,
  with one action, *Finish the settlement*. Finishing repeats the stored amounts
  and day and works nothing out again: a refund that went out is not sent again,
  a corrective invoice and a debit note already issued are taken as they are, and
  what is missing is made. Any other choice — store credit instead of the refund,
  another payment method, another amount, no corrective invoice — is refused with
  `409 RETURN_SETTLEMENT_DECIDED`. The reason of a deduction is not compared; the
  stored one is used. A settlement that [pays nothing out](#order-not-paid) is the exception:
  no money has moved, so other choices replace it. A corrective invoice it already issued keeps its
  amounts, and the return is settled at them.
- **What the page says of the money.** That it went out; that no refund is
  recorded, so finishing may send it through the gateway; or, when the gateway's answer is not known, that the refund may
  already have gone out.
- **What waits.** While the settlement is open, `409 RETURN_SETTLEMENT_UNFINISHED`
  refuses settling another case of the order, moving the case to another status,
  changing its *Parcel refused* mark or the consumer's consent, and removing the
  workflow step the case needs to close (or the status `resolved`). The order's
  first VAT invoice waits too, and is then issued by itself if it was due
  automatically (see *Invoices*).
- **When the refund is unconfirmed.** The gateway may have refunded and its answer
  was lost, or it reported a failure that does not say that no money moved (see
  *Gateway refunds* in *Payments*). The decision then stays, and the page asks
  the operator to check with the payment provider. *Finish the settlement* asks
  the gateway again under the same key. Otherwise the operator states what the
  provider says, where the settlement read carries `refundUnconfirmed`; both
  statements need the permission a settlement needs, and work without the
  gateway's module:
  - **The refund was made** (`refundMade`, with the provider's `reference` and the
    `date`): it is recorded as issued, no money is sent, and the settlement is
    finished. The audit log records it (`refundStatedMade`).
  - **No refund was made** (`refundNotMade: true`): the case is settled another way.
    The audit log records it (`refundStatedNotMade`). `refundUnconfirmed.notMade`
    says when it is not taken: the provider has reported a refund on the payment
    that may be this one (`partly_reported`; the page shows both amounts. If the
    refund is not at the provider, make it there by hand and state that it was
    made), the
    corrective invoice was issued (`corrected`), or `invoices` is switched off and
    may know of one (`invoices_off`). Switch it on then; a settlement that issues
    no corrective invoice does not need it.
  - **No refund was made, and the return is not to be settled now** (issue #3342).
    *No refund was made: take the settlement back* takes the statement with a reason,
    and is refused in the same cases. The started settlement is gone and the return
    stays open: settle it later, reject it, or cancel it where your workflow has that step
    (the default one does not, for a received return). No money is sent. What the
    settlement took off a debt on a credit limit is owed again, and all of it happens
    together or not at all. If the money did go out after all, it is paid a second time
    when somebody settles the return again. The audit log records
    `payment.refund_stated_not_made` and `return.settlement_decision_dropped`. The API is
    `POST /api/v1/admin/returns/:id/refund-statement`, as for a return that has ended.

  A refund the provider has reported in full since counts as made when it is the
  payment's only one and nothing was reported before it: *Finish the settlement*
  then ends the case without asking the gateway. A refund of the same amount made
  in the provider's panel meanwhile reads the same, so record a refund made there
  on its case. The page also warns when another refund of the payment was stated
  as made by hand (`otherStatedMade`): the reported amounts then say nothing about
  this one.
- **When the return has ended and its refund is still unconfirmed** (issue #3419).
  An earlier version could let a return be settled another way, or rejected, while
  nothing confirmed its refund. The amount holds the payment (see *Gateway
  refunds* in *Payments*), and a card on the return page asks what happened. An
  operator with `returns:write` states it, always with a reason:
  - **No refund was made**: the amount is free for other refunds again. While the
    provider reports a refund nothing explains, the form shows both amounts and
    asks to confirm that it is another one. The confirmation holds for the amount
    shown: when the provider reports another one meanwhile, nothing is saved and
    the form asks again (`partly_reported`).
  - **The refund was made**, with the provider's reference and date, not before
    the refund was asked for: it keeps counting. The page then warns for good that
    the customer was paid beyond the outcome of the return. Nothing is reversed:
    recover the money outside the platform.

  Neither changes the return, issues a document or sends an e-mail. An outcome is
  stated **once**: a second statement is refused with who stated it and when, and a
  wrong one cannot be corrected in the platform. The reason and the reference are
  for administrators only; the audit log records who, as
  `payment.refund_stated_not_made` or `payment.refund_stated_made`. The reason
  is erased with the customer's data (see *Erasing personal data*); the outcome, who
  stated it, when and the reference stay. The card stays on the return and shows what was stated; it is not shown while
  `payments` is off. A refund the gateway definitely refused holds nothing and shows no
  card. The API is
  `GET` and `POST /api/v1/admin/returns/:id/refund-statement`.
- **When the provider reports a refund after it was stated that none was made**
  (issue #3342), its word goes first. The refund is unconfirmed again
  (`reportedAfterStatement`), never made by itself, because the report does not name the
  refund it is about. Only what no confirmed refund of the payment explains, and what was not
  reported yet when the statement was made, counts. The statement stays in the audit log.
  While another return of the order has a refund nobody confirmed, the report may be of that
  one: first state what happened to it. If that one was made and explains the report, the
  warning goes.
  - **On an open return** the page warns, and the settlement asks about the refund as
    before the statement. A settlement as a refund that states nothing is refused, through the
    API too (`RETURN_REFUND_STATEMENT_REFUSED`, `reported_after_statement`), and no money is
    sent. If the money did go out, settle the return as a refund and state that it was made:
    no money is sent then either.
  - **On a return that has ended** the page warns for good, with the amount reported. Ask
    the provider, and settle it with the customer outside the system. No other statement is
    taken.
  - A return settled again as a refund before the report came has been paid twice, as the
    form said it would be. The page then warns that the provider reports more refunded on
    the payment than the refunds known on the platform explain, with both amounts and a link
    to the order. What was reported before the return's refund was asked for is not counted,
    so an older refund made in the provider's panel raises no warning; a later one does.
- **Before you uninstall `payments`, `invoices` or `credit_limits`**, finish every started
  settlement. After a normal uninstall, install the module again and finish it. Never
  uninstall one of them with `--hard` while a settlement is started: the record of what was
  paid is deleted and cannot be restored.
- **A refund reported on another payment.** When the order has another paid
  payment on which the provider reported a refund no confirmed refund explains, the page
  names its amount (`reportedOnOtherPayments`). It is never counted as this one.
- **When the corrective invoice can no longer be issued** (issue #3412), because the
  invoice was corrected by another document meanwhile, say, *Finish the settlement*
  is refused each time for that reason. The page then also offers *Finish without the
  corrective invoice* (`withoutCorrectiveInvoice`; the settlement read says
  `correctionRefused`). It repeats the decision, sends no money, issues the debit note
  of the decision and closes the case, which then holds back neither the order's other
  returns nor its first VAT invoice.
  - It needs the money to have moved: by the platform's record, by the operator's
    statement that an unconfirmed gateway refund was made (`refundMade`), or, where
    the platform holds no record that it was paid, by their statement that they paid it
    by hand (`refundPaidByHand`). `payments` then records it as made, so a refund that
    was waiting to be paid by hand is not paid again. A refused request states nothing.
  - The operator may enter the number and the date of the **document that replaces the
    correction**. The case page shows it, the audit log records it, and nothing more
    is issued for the case (`replaced`). The buyer does not see it.
  - Without one the correction stays to be issued (`failed`). The case page says so and
    offers *Issue corrective invoice* and *Enter the replacing document*, both under the
    permission a settlement needs. The case is marked *Correction to issue* on the
    returns list until either is done. The list's **Corrective invoice** filter
    (`correction=to_issue`), and *Corrective invoices to issue* in the command palette,
    show all such cases, oldest first, with those whose correction was refused after the
    order's first VAT invoice and those settled before this list existed.
  - The audit entry names the code the correction was refused with
    (`correctionRefusedWith`).
  - A case an earlier version left behind has no decision, so it is not offered there at
    first. Settle it again on the form: when the platform holds a record of its refund or
    credit, the decision is stored although the correction is refused, no money is sent, and
    the action is then offered. A refund paid by hand that the platform holds no record of
    counts as not started, so such a case is settled as a new one.
- **When it is dropped.** If no money can have moved — the gateway definitely refused the
  refund, or `payments` refused it before asking the gateway — the decision is
  dropped and the case is settled afresh. This holds for a repeated attempt too,
  when `payments` or `credit_limits` confirms that none was asked for before. While
  no money is recorded, a repeated attempt also checks the corrective invoice again
  before it moves any; a store credit whose correction can no longer be issued is
  dropped. A started refund is kept then, because it may have been paid by hand. Two attempts made at the same time do
  not pay twice: the second waits for the first and then reads its decision.
- **A decision that cannot be read** — written by a newer version, say — is
  refused with `409 RETURN_SETTLEMENT_DECISION_UNREADABLE`, never worked out
  again. Finish such a case with the version that started it.
- **Cases an earlier version left behind** have no decision. When a refund, a
  credit or a corrective invoice of such a case is found, the case is settled
  with those figures: the amounts entered must match the corrective invoice's to
  the cent, one cent of rounding per line aside, and the invoice's are stored. A
  recorded refund or credit decides the resolution. A refund paid by hand left no
  record; there the operator says how the case is settled, and the audit log
  records that they did. Money moved by such an attempt that left neither a
  record nor a corrective invoice cannot be known. While such a case is open and may
  hold an old attempt, the order's other cases are refused with
  `409 RETURN_SETTLEMENT_UNFINISHED` until it is finished.
- **When a module that would know is switched off.** Such an old attempt is looked
  for in `payments`, `credit_limits` and `invoices`. If one of them is switched off,
  settling an order with an open case filed before the upgrade is refused with
  `409 RETURN_EARLIER_ATTEMPT_UNKNOWN`, which names the module. Switch it on, or
  confirm on the case page that nothing was paid, credited or issued
  (`nothingDoneEarlier: true` in the request); the audit log records the statement
  and the modules (`nothingEarlierStatedFor`). The
  statement is refused when the case's corrective invoice was issued, which happens
  only after its money moved: switch the module on. Orders whose open cases were all filed
  after the upgrade need nothing, nor does a module that was never installed.

Erasing the customer's personal data removes the reasons from an open decision;
the settlement still finishes.

## An order with no recorded payment {#order-not-paid}

An order that is *awaiting payment*, or whose payment *failed*, has no recorded payment, so a
refund of its goods would pay out money the shop never received (issue #3757). The settlement form
says so, and the operator chooses what becomes of the money:

- **Nothing is paid out, and the amount to pay goes down.** Selected from the start for a refund. The case is settled, its corrective
  invoice is issued as for any refund, and what the customer has to pay for the order is lower by
  the amount settled: the products, and the delivery and surcharge where the case refunds them. A
  company's return of every product still leaves the delivery and the surcharge to pay. The order
  keeps its total and its payment status. The order page in the panel and in the shop, the bank
  transfer details, the case page and the settlement e-mail show the lower amount.
- **The money did arrive, so it is given back.** The settlement goes on as for a paid order, and the
  audit entry records the choice. The order is *not* marked as paid by it: do that on the order page.

A credit needs the money to have arrived. A replacement or a repair asks nothing, nor does an order
bought on a credit limit, whose debt is lowered instead. Cases settled before 0.118.0 are not
changed.

- **Damages** cannot be withheld when nothing is paid out, because the debit note says that they
  were deducted from the refund. Settle with a lower approved amount or a fee if that is correct;
  otherwise record the payment of the order first.
- **Started and not finished.** The case page offers *Settle again with other choices* beside
  *Finish the settlement*, for example when the money did arrive after all.
- **What counts as paid.** An invoice and the figures of the order's *refunded* mark never count this
  settlement as a refund. For an order marked as paid with no captured payment they count its total
  less the amount it was lowered by.
- **Said to have arrived on another return.** Once a return of the order was settled as *The money did
  arrive*, a later one can only be paid out: the form says which return it was, and the API refuses
  `amount_due_lowered` with `409 RETURN_PAYMENT_STATED_RECEIVED`. The other way round is allowed: a payout
  after a return that lowered the amount.
- **Money reported but not booked.** A payment the provider reported in an amount other than the one due is
  not booked (see the `payments` page). The settlement form lists such amounts beside the question, so check
  them with the provider before you choose.
- **Paid meanwhile.** When the order is marked as paid between opening the form and the end of the
  settlement, nothing is settled: `409 RETURN_PAYMENT_RECORDED`, and the operator settles again as
  for a paid order. A case already settled keeps its result, and a later return of the same order is
  paid out.
- **The rest is not paid online.** A new online payment would take the full total, so *Pay again* is
  not offered and `payments` refuses it (`PAYMENT_AMOUNT_LOWERED`); the shop agrees with the customer
  how to pay the rest. A payment opened before the settlement can still take the full total. The order
  page then says how much the customer paid and how much is owed to them, from the payment's own amount,
  and is where you record that you returned it (see [The amount to pay after a
  return](orders.md#the-amount-to-pay-after-a-return)). The case only says that a difference is owed, with a
  link to the order. An order that an operator marked as paid shows no such amount, because nobody recorded
  how much arrived: it counts as if the difference had already been given back, so return it yourself if the
  customer paid the full total.
- **A consumer's withdrawal** settled this way ends its deadline to reimburse and leaves *Refunds due
  to consumers*, as nothing is owed to the consumer. When a payment opened before takes the full total
  afterwards, a deadline runs for the difference owed (issue #3887; see *A payment after nothing was paid out* in
  [The deadline to refund a consumer](#refund-deadline)).
- **Before you switch `returns` off.** While it is off, nothing knows what a return lowered: an unpaid order
  shows its full total as the amount to pay, *Pay again* takes the full total, and an invoice states it. Finish
  the unpaid orders with a lowered amount first: collect the rest, or mark them as paid.
- **The order stays open.** Settling a return cancels nothing. When everything on the order was given
  back, no goods are known to have been sent and the order is neither completed nor closed, the case
  page says that the order still has to be cancelled so that its goods are released, with a link to
  the order (`orderToCancel` in the API). This holds for a paid order too.

Through the API, `GET /api/v1/admin/returns/:id/settlement` answers `paymentNotRecorded: true` for such
an order, with `paymentStatedReceivedBy` and `unmatchedPayments` where the points above apply, and `POST` takes `paymentNotRecorded`: `amount_due_lowered` or `payment_received`. A refund
or a credit without it is refused with `422 RETURN_PAYMENT_NOT_RECORDED`. The order's reads carry
`amountDue` (`lowered`, `due`, and for the admin `overpaid`), and the case `amountDueLowered`.

## The sum before you settle {#settlement-sum}

The settlement form shows what the settlement comes to above *Settle case*: the goods, the delivery and the
payment surcharge given back, their total, what is withheld, what lowers a debt on a credit limit or the
amount to pay for the order, and what is paid out, by the payment gateway or by hand. A credit shows
what is credited to the customer. The server works the sum out, by the same rules as the settlement
itself (issue #3859).

- Each change of the form asks for a new sum. Until it arrives, while the form is refused, or while an amount
  is not a number, no sum is shown and *Settle case* settles nothing.
- What is still missing, such as a payment method, is listed below the sum.
- When the order changes after the sum was shown and a refund would pay out another amount, the
  settlement is refused with `RETURN_PAYOUT_MISMATCH`, and the form shows the new sum.
- A replacement, a repair and a case settled outside the platform move no money and show no sum.
- A failed payout and a document that cannot be issued are not foreseen: they are known only when you
  settle.

Through the API, `POST /api/v1/admin/returns/:id/settlement/preview` takes the body of the settlement and
needs the same permission, `returns:write`. It writes nothing, sends nothing and leaves no audit entry.
It answers `currency`, `resolutionType`, `total`, `goods`, `delivery`, `surcharge`, `withheld`,
`debtLowered`, `amountDueLowered`, `credited`, `paidOut`, `paidOutBy` (`gateway`, `hand`, or `null` when
nothing is paid out) and `missing`. What is only missing stands in `missing` beside the figures:
`payment_method`, `refund_method_consent`, `deduction_reason` (with `returnCaseItemId`),
`payment_not_recorded`, `nothing_done_earlier` and `resolution_note`. What is wrong, such as more than was
paid, is refused as the settlement refuses it. Send `paidOut` back as the settlement's `payoutAmount`, so
that it is refused when the figure has changed.

## A refund that a person pays out {#refund-payout}

A settlement records a refund at once, but only a payment gateway sends the money by
itself. A refund by bank transfer, one the gateway left to the shop (`pending_manual`), and
a credit that raised no credit limit are sent by a person, later. The case page then shows
*Refund payout* with the amount to send, without what only lowered a debt on a credit limit:

- *Mark as paid out* records when it was confirmed and by whom. Confirmed twice, or from two
  windows, it keeps the first date. *Take back the confirmation* clears it.
- A refund that a gateway made shows nothing here and cannot be confirmed
  (`409 RETURN_REFUND_STATEMENT_REFUSED`, `no_payout_due`). A settlement finished with the
  statement that the refund was paid by hand is confirmed by it.
- For a refund left as `pending_manual`, the first confirmation also tells `payments`
  (`statePaidByHand`), so no gateway is asked for it later and it counts against what the
  payment can still refund. Taking the confirmation back leaves that as it is: the money is
  still to be sent by hand. While `payments` is switched off, such a refund cannot be confirmed.
- The refund counts as given back from the confirmation on: on an invoice or a proforma issued
  later, and in the figures of the order's *refunded* mark. Until then the shop owes it. When the
  payment provider reports the same money too, it counts once.
- The settlement state, the case's status and the documents already issued do not change, no e-mail is sent,
  and the buyer is not shown any of it.
- Of the refunds settled before this was recorded, only those left as `pending_manual` ask for
  a confirmation. Nothing on the others says who sent them.

## The deadline to refund a consumer {#refund-deadline}

A consumer who withdraws is refunded within 14 days of the day the shop received the
withdrawal (Directive 2011/83 art. 13(1)). The days are counted as in *Counting the windows*,
and a last day on a Saturday or Sunday moves to the Monday. The shop may withhold the refund until the goods, or the proof
that they were sent back, arrive (art. 13(3)).

- **On the case**, *Refund deadline* says by when the consumer has to be refunded, and what the
  case waits for. **On the list**, the column *Refund due* shows the same with the date. The
  filter of that name (`reimbursement`, several values separated by commas) sorts the earliest
  date first (`reimbursementDueAt:asc`). *Refunds due to consumers* in the command palette opens
  the list on `overdue`, `due_soon`, `payout_pending` and `settlement_unfinished`.

  | State | Meaning |
  | --- | --- |
  | `awaiting_goods` | goods are expected, and neither they nor the proof of sending arrived |
  | `on_track`, `due_soon`, `overdue` | one of them arrived, or no goods are expected; `due_soon` starts three days before the date |
  | `payout_pending` | settled, and a person has not confirmed the payout yet (see *A refund that a person pays out*) |
  | `settlement_unfinished` | a settlement was started and not finished, for example because a gateway did not confirm the refund. The money may have moved: finish the settlement before sending any |
  | `reimbursed` | a gateway sent the refund, its payout is confirmed, or the case was settled another way. The list shows nothing |

  A case rejected, cancelled or closed without a settlement has no deadline. Nor has one whose order
  has no recorded payment: nothing is owed, by the same rule the settlement goes by. When a payment
  is recorded, the deadline is back with the same date; the list and the bell follow within an hour.
- **The goods arrived** when the case first enters `received` while goods are expected, or an inbound shipment is marked
  received. In a workflow without `received`, mark the shipment. **The proof of sending** is
  the first inbound shipment recorded with a tracking reference. **Record inbound shipment** on the
  case asks for the tracking number in a dialog before anything is recorded. It may be left empty;
  while it is, the dialog says that the deadline goes on waiting for the goods. One confirmation
  records one shipment.
- **No goods are expected** when nothing had left the shop. Such a case does not wait: it is on the
  list and rings the bell as if the goods had arrived, and the case says why. The customer is told,
  on the page of the case and in the e-mail about its approval, that they have nothing to send back.
  - The shop takes it so when the withdrawal arrives and both hold: nobody has worked on the order
    (it is in its initial status, or only its payment has moved it), and it has no shipment other
    than a failed one. In every other case, also when the shop cannot know, the case waits for the
    goods.
  - *No goods are coming back* on a waiting case says otherwise, with a reason. The refund then no
    longer waits; after the 14 days the case is overdue at once, and the dialog says so. *Goods are
    coming back* takes it back, and also corrects the shop when a parcel had left without a change of
    the order's status.
  - When a part of the order was sent, goods are expected. If the customer withdraws only from lines
    that never left, say that no goods are coming back.
  - Such a case is settled from *Authorized*, without *Received*, whatever the workflow allows between
    them; a plain status change still follows the workflow. The detail answers
    `settlesWithoutGoods: true` while it can be. *Goods are coming back* closes that way until the goods
    are received, except for a settlement already started and not finished, which is still finished
    from *Authorized*. Goods received after the settlement are recorded, and the case keeps its status.
- **Received before the case was filed**, for example by e-mail: *Set an earlier date received*
  asks for the date and how the withdrawal was received, and counts the deadline again. The date
  is never later than the filing (`422`, `details.code: 'received_after_submission'`).
- **Not a consumer after all**: a personal account can buy for a business, which only the shop
  can tell. *Take out of the deadline* asks for a reason and keeps it on the case with who gave
  it; *Put back into the deadline* undoes it. The case stays a consumer withdrawal otherwise,
  with the consent it needs for another resolution.
- All of these need `returns:write`. On a case that is not a consumer withdrawal they answer `422`
  (`details.code: 'not_consumer_withdrawal'`), and *No goods are coming back* also once goods or the
  proof of sending are recorded (`goods_on_record`). The audit log records that a reason was given,
  not its text; anonymising the customer clears it. The buyer sees neither the deadline nor a reason.
- **The bell** tells every administrator who may view returns (`returns:read`) once when a refund
  is due soon and once when its date has passed, also while a payout is not confirmed or a
  settlement is not finished. While the refund may be withheld it only asks, once, two days before
  the date, whether goods are coming back, unless somebody has said so on the case. It names no
  customer. A date set anew is told anew.
- **A payment after nothing was paid out.** A consumer's withdrawal from an
  unpaid order settled with *Nothing is paid out, and the amount to pay goes down* has no refund to make.
  When a payment opened before still takes the full total, the order owes the consumer the difference,
  and the case is back under *Refunds due to consumers* for that difference only (issue #3887):
  - The deadline is 14 days, as for any withdrawal, counted from the day the payment was received,
    because nothing was owed before. While goods are expected and neither they nor the proof of sending
    arrived, the refund may wait for them, as above.
  - The column *Refund due* shows that date, and the amount column what is still owed, for example
    *60,00 zł owed after a late payment*. The case page says when the payment was received. It does not
    offer *Set an earlier date received*, because that day does not move this deadline.
  - The bell rings for it as for any refund: once when it is due soon, once when it is late.
  - When you record on the order that you returned a part of the difference, the case stays listed for
    the rest. Once all of it is recorded, the case leaves the list and the bell within an hour. If a
    record is withdrawn after that, the case is listed again within an hour, with the same deadline.
  - The case is judged when `payments` reports the payment, and every hour while a difference is owed.
    The hourly job also judges every such withdrawal for 60 days after its settlement, and for 60 days
    after its difference was due, so a payment whose report was lost, for example while `returns` was
    off, is found within an hour. A payment that arrives later is judged when it is reported. While
    `payments` is off, no such deadline is counted. An order that an operator marked as paid has none either, because
    nobody recorded how much arrived.
  - A company's order has no such deadline, and neither has a case that was settled with a payout.
  - A customer who deleted their account: a case settled this way had no transfer to make, so its
    refund account number was cleared with the rest of the personal data, and the payment does not
    bring it back. Ask the customer where to send the difference.
- **Returns filed before the upgrade** that are still open get their deadline from the hourly
  `returns-housekeeping` job, which first works out whether the return was a consumer's
  withdrawal, as filing one does. What it finds is not announced: a case that is late already
  shows in the list, and the bell rings only for what changes afterwards. The audit log records
  `return_case.consumer_withdrawal.classify`. A closed case is left as it is.

## Refusals

Each refusal below has its own code and a sentence in English and Polish,
which names the values in `details`. The buyer reads it in the language the
storefront asked for, the operator in their own. Until issue #625 they were
`VALIDATION_FAILED`, most with the reason in `details.code`; the status is
unchanged. The status code travels as `details.statusCode`, because
`details.code` is the slot for a refusal's token.

| Code | Status | When | `details` |
| --- | --- | --- | --- |
| `RETURN_ORDER_NOT_ELIGIBLE` | `422` | `POST /api/v1/returns` — the order is not completed yet | `orderId` |
| `RETURN_WITHDRAWAL_UNAVAILABLE` | `422` | `POST /api/v1/orders/:orderId/withdrawal` — the order cannot be withdrawn from | `reason`: `not_consumer`, `period_ended`, `order_cancelled` or `nothing_to_withdraw` |
| `RETURN_WITHDRAWAL_CANCELLED` | `409` | the same route, and `POST /api/v1/returns` — the submission key belongs to a withdrawal cancelled since; confirm again with a new key | `returnCaseId` |
| `RETURN_WITHDRAWAL_SUBMISSION_ID_USED` | `422` | `POST /api/v1/orders/:orderId/withdrawal` — the `submissionId` was used for other content, another order or another case | — |
| `RETURN_WITHDRAWAL_CUSTOMER_ONLY` | `403` | the same route, and `POST /api/v1/returns/:id/cancel` for a withdrawal — sent from a support session | — |
| `RETURN_WITHDRAWAL_RATE_LIMITED` | `429` | the first of these routes — more than 10 confirmations from one account within the hour | `minutes` |
| `RETURN_QUANTITY_EXCEEDS_RETURNABLE` | `422` | `POST /api/v1/returns` — a line asks for more than it can still return | `orderItemId`, `requested`, `remaining` |
| `RETURN_REASON_INACTIVE` | `422` | `POST /api/v1/returns` — the reason was switched off (an order's case or a complaint without an order) | `reasonId` |
| `RETURN_COMMENTS_CLOSED` | `409` | a comment on a case in a terminal status | `returnCaseId`, `statusCode` |
| `RETURN_CASE_CLOSED` | `409` | `POST /api/v1/returns/:id/select-delivery-method`, `POST /api/v1/returns/:id/attachments` or `POST /api/v1/returns/track/attachments` on a case in a terminal status | `returnCaseId`, `statusCode` |
| `RETURN_DELIVERY_METHOD_UNAVAILABLE` | `422` | the same route — the return delivery method is not offered | `returnDeliveryMethodId` |
| `RETURN_SETTLEMENT_IN_PROGRESS` | `409` | `POST /api/v1/admin/returns/:id/settlement` — another return of the order is being settled; try again | `orderId` |
| `RETURN_SETTLEMENT_DECIDED` | `409` | the same route — the settlement was started with other choices, shown in `details`; finish it with those | `code` (`refund`, `credit`, or `correction` for a case an earlier version left behind), `resolutionType`, `total`, `currency`, and the decision's `lines`, charges, `refundPaymentMethodId` and `createCorrectiveInvoice`, or the correction's `number`, `correctionId` and `lineAmounts` |
| `RETURN_SETTLEMENT_UNFINISHED` | `409` | settling another case of the order, or changing the case or the workflow it needs, while a settlement is open | `reference`, `returnCaseId` |
| `RETURN_SETTLEMENT_DECISION_UNREADABLE` | `409` | the settlement route — the stored decision cannot be read | `reference`, `returnCaseId` |
| `RETURN_EARLIER_ATTEMPT_UNKNOWN` | `409` | the settlement route — a case filed before the upgrade may hold an earlier attempt, and a module that would know is switched off; send `nothingDoneEarlier: true` to state that nothing was done | `code` (`payments`, `credit_limits` or `invoices`, the first of them), `modules`, `reference`, `returnCaseId` |
| `RETURN_CORRECTION_WAIVER_REFUSED` | `409` | the settlement route with `withoutCorrectiveInvoice`, and the replacement route — the case cannot go without its corrective invoice | `code` (`not_started`, `correction_possible`, `money_not_moved`, `future_date`, `not_to_issue`), `returnCaseId` |
| `RETURN_PAYOUT_MISMATCH` | `422` | the settlement route — `payoutAmount`, what the request expects a refund to pay out, is not what is to be paid out: the order has changed since, or a part lowers a debt on a credit limit | `requested`, `payable`, `lowered`, `currency` |
| `RETURN_PAYMENT_NOT_RECORDED` | `422` | the settlement route — a refund or a credit of an order with no recorded payment, without `paymentNotRecorded`; a credit needs `payment_received` | `code`: `refund` or `credit` |
| `RETURN_PAYMENT_RECORDED` | `409` | the settlement route — nothing was to be paid out, and the order has been paid since | `returnCaseId` |
| `RETURN_PAYMENT_STATED_RECEIVED` | `409` | the settlement route — nothing was to be paid out, and another return of the order was settled on the statement that the money did arrive | `returnCaseId`, `reference` of that return |
| `RETURN_DAMAGES_WITHOUT_PAYOUT` | `422` | the settlement route — damages withheld while nothing is paid out | — |
| `RETURN_REFUND_STATEMENT_REFUSED` | `409` | the settlement route (`refundMade`, `refundNotMade`), `POST …/refund-statement` and `PUT …/refund-payout` — what the request states about the case's refund does not agree with what is known | `code` (`partly_reported`, `corrected`, `invoices_off`, `none_unconfirmed`, `future_date`, `case_open`, `before_request`, `already_stated`, `no_payout_due`, `gateway_asked` or `reported_after_statement`), `returnCaseId`, with `partly_reported` and `reported_after_statement` `amount`, `reported`, `currency`, and with `already_stated` `statedBy`, `statedOn` |
| `RETURN_REFUND_EXCEEDS_PAID` | `422` | the same route — a refund above what may be refunded, for a line or, with `code` `delivery` / `surcharge`, a charge | `returnCaseItemId` (a line), `requested`, `maximum`, `currency` |
| `RETURN_REFUND_GATEWAY_FAILED` | `502` | the same route — the payment gateway refused the refund; nothing is settled. With `code` `unconfirmed`, nothing confirms that no money moved, and the settlement stays open | `code`, `settlementState`, `failureReason` (the gateway's words), `providerDetails` |
| `RETURN_STATUS_CODE_TAKEN` | `409` | `POST /api/v1/admin/returns/statuses` — another status has the code | `statusCode` |
| `RETURN_STATUS_TERMINAL_HAS_TRANSITIONS` | `409` / `422` | marking a status with outgoing transitions terminal (`code` `mark_terminal`), or a transition from a terminal status in `PUT …/transitions` (`code` `add_transition`) | `statusCode`, and `outgoingCount` or `toStatusCode` |
| `RETURN_STATUS_NOT_DELETABLE` | `409` | deleting the initial status (`code` `initial`) | `statusCode` |
| `RETURN_STATUS_IN_USE` | `409` | deleting a status cases are in | `statusCode`, `caseCount` |

Amounts are two-decimal strings. An unknown order line or return line, an
unknown reason id, a missing refund payment method, a blank rejection reason
and a transition naming a status that does not exist stay `VALIDATION_FAILED`.

A refund settlement on a gateway order can also be refused by the `payments`
module before the gateway is called, with nothing settled:
`422 PAYMENT_REFUND_EXCEEDS_REMAINING` when the refund, lines and charges
together, is more than the order's payment can still refund (`maximum` says how
much can), and `422 PAYMENT_REFUND_AMOUNT_CHANGED` when a retried settlement
asks for a different amount than the refund already made for the case. A
settlement retried after its refund went through — the corrective invoice
failed, say — settles without refunding a second time (see *A settlement started
and not finished*). The *Payments* module
page describes both.

## Where the goods go back, and who pays {#return-shipping}

Two settings of the **Returns** group say how the goods travel back. Both can be set for the whole
shop and, on a sales channel, for that channel alone.

- **Return address** (`returns.return_address`) — where customers send the goods back. It is a
  form of its own on the Settings screen: **Recipient name**, **Company**, **Street and number**,
  **Postal code**, **City**, **Country** (picked from the list) and **Telephone**. Company and
  telephone are optional; the fields marked * are needed. Saved with a field missing or wrong,
  the address is refused, the field says what is wrong, and the cursor moves to the first such
  field. **Clear address** empties the form; saved empty, no address is shown anywhere. Pick a
  sales channel under *Editing for* to give that channel an address of its own. The address is
  read each time it is shown, so a change reaches every open case. A stored value the form cannot
  show whole, such as one written through the API with a field the address does not have, is
  shown as JSON text instead, so that nothing is overwritten unseen.
- **Who pays for sending the goods back** (`returns.return_shipping_cost_bearer`) — *Not stated*
  (the default), *The customer* or *The shop*. For a consumer's withdrawal this setting decides.
  For an ordinary return, a return filed inside the free-return window is the shop's to pay, and
  outside it the setting decides. While the setting is *Not stated*, nothing is said on any case. A complaint never says who pays. What a case says is fixed
  when it is filed: changing the setting later changes no case, and a case filed before this
  release says nothing.

**Where they are shown.** The confirmation of a withdrawal (`return_withdrawal_acknowledgement`),
the e-mail about an authorised return or complaint (`return_authorized`, and
`return_guest_authorized` for a guest), the customer's page of the case and a guest's tracking
page. The withdrawal form's review and receipt say who pays, not the address. The e-mail
templates carry three new variables:

| Variable | Value |
| --- | --- |
| `returnAddress` | The address on one line, the country named in the e-mail's language; empty when none is shown |
| `costByShop` | `yes` when the shop pays, otherwise empty |
| `costByCustomer` | `yes` when the customer pays, otherwise empty |

**When they are shown.** Only while the customer still has goods to send:

- **From when.** A consumer's withdrawal shows both at once. An ordinary return or a complaint
  shows the address on its page from *Authorized* on, when the shop has agreed to take the goods
  back; the cost of an ordinary return shows from filing.
- **Until when.** Both disappear once the goods are received, or once a parcel with a tracking
  reference proves they are on their way. A parcel recorded without a tracking reference proves
  nothing and keeps them. The case records its goods as a whole, not line by line, so the first
  receipt or proof ends both for the whole case.
- **Goods that never left the shop.** A withdrawal from an order nothing was sent of shows
  neither, and its form does not say who pays. The case still records what it stated, so the
  sentence appears once the operator marks the goods as coming back after all.
- **The address alone** is not shown while it is not set, or while its stored value is no valid
  address (that is logged), and not when a return delivery method was chosen on the case,
  because a courier or a locker fetches the goods. The sentence about the cost does not depend
  on the delivery method.
- **Never** on a closed or settled case, and never in the operator's view of a case.

**The case's recorded bearer** (`returnCostBearer`, beside the cost of a chosen delivery method)
follows the same rule as what the customer is told, so the two never disagree. It is written when
the case is filed, and when a return delivery method is chosen; there, a case that stated who pays
keeps it.

### Upgrading to 0.118.0 {#return-shipping-upgrade}

- The setting **Return cost bearer outside the free-return window**
  (`returns.default_cost_bearer_outside_window`) is removed. A shop that had it set to *The
  shop* now has **Who pays for sending the goods back** set to *The shop*, at the same scope, and
  tells its customers that the shop pays. A value of *The customer* is not carried over: set the
  new setting to *The customer* to tell them so.
- Set **Return address** to have the address shown.
- A template you edited does not get the new blocks. Add them by hand in **Messaging →
  Transactional emails**, for example
  `{{if returnAddress}}Send the goods back to: {{var returnAddress}}.{{/if}}` and
  `{{if costByShop}}The shop pays for sending the goods back.{{/if}}{{if costByCustomer}}You pay for sending the goods back.{{/if}}`.

## Counting the windows

Both windows this module judges — the channel's free-return window and the
consumer's statutory withdrawal period — count from the same moment: when the
order entered its fulfilment-completing status (`completingStatusEnteredAt`,
from `OrderReturnContextPort`). An order that has not been completed has not
started either period. The platform has no delivery date (a shipment's success
is the carrier accepting the parcel, which is earlier than the consumer
receiving it), so the operator completing the order is the closest fact there
is; the Orders page asks operators to complete an order when the goods have
been delivered. This module does not read Shipments for it, so switching
Shipments off changes nothing about either window.

- **Calendar days in the time zone of the sales channel.** A period of *n* days
  ends at the end of the *n*-th calendar day after the day of completion, in the
  zone set on the channel's page (`sales_channels.time_zone`, default
  `Europe/Warsaw`). `returns.time_zone` is empty by default; a zone named there
  (an IANA name, settable per sales channel; one the runtime does not know is
  refused) is used instead. The day of completion itself is not counted.
- **Weekends.** A last day on a Saturday or Sunday moves to the following
  Monday. Public holidays are not counted: there is no holiday calendar.
  When the last day is a public holiday, accept a statement made on the next working
  day; the 7-day grace keeps the withdrawal open for it.
- **The statutory period** is 14 days, whatever `returns.free_return_days` says
  — a channel set to `0` or to fewer days cannot shorten it.
- **A 7-day grace.** An operator may complete an order before the parcel
  arrives, so the consumer's withdrawal stays possible for 7 calendar days after
  the later of the statutory end and the channel's free-return window. A
  withdrawal made after the statutory end is accepted, and the **Consumer
  withdrawal** panel of the open case says when the 14 days ended, for the
  operator to judge (see [Consumer withdrawals: a guide for the
  shop](./consumer-withdrawals.md)).
- **What the customer reads.** The page of the order, the form and the e-mail about
  a cancelled withdrawal say that the date counts from the day the shop completed
  the order, and that a customer who received the goods later has longer. While the
  shop's own longer period runs, the form names its end instead of saying that the
  14 days ended (`shopPeriodEndsAt`).
- **What the operator reads.** The dates of the case that concern its deadlines are
  shown in the zone the period is counted in, with its name (`timeZone`).

In earlier releases the free-return window ended exactly `free_return_days × 24 h`
after the order's last edit. It now ends up to a day later (up to three over a
weekend), never earlier. The statutory period and the grace are computed by
`domain/withdrawal-period.ts`; *The withdrawal function* below uses them.

## Consumer withdrawal

A consumer who buys at a distance may withdraw from the contract within the
statutory period without giving a reason, and is then reimbursed by the same
means of payment unless they expressly agree otherwise (Directive 2011/83
art. 9 and 13(1); in Poland, art. 27 and 32 of the *ustawa o prawach
konsumenta*). This module tells such a case apart from any other return and
settles it accordingly.

- **Which case is a consumer withdrawal.** A `return` (never a complaint) by a
  **personal** Organization (the one every consumer gets at checkout; never a
  company), filed while the withdrawal is still possible for the order: the
  statutory 14 days, the channel's longer free-return window, and the 7-day grace
  after both (see *Counting the windows*). The answer is stored when the case is filed and the
  case detail reports it as `consumerWithdrawal`; the admin case view marks the
  case **Consumer withdrawal**. A personal Organization's return filed after the
  grace is a commercial return under the shop's own policy, and nothing below
  applies to it. *Personal* is judged at the moment the order was placed: an
  order placed while the Organization was personal stays a consumer's after an
  operator converts that Organization to a company. The order records it when it is
  placed; an order placed before it did goes by the Organization and the time of its
  conversion. A personal account that gave a tax ID at checkout may withdraw as well:
  the **Consumer withdrawal** panel shows the tax ID, because the purchase may have
  been made for a business, and the operator decides. For a statement
  that reached the shop another way, for example about a company's order, an
  operator marks the return (see *Mark a return as a consumer's withdrawal*).
- **Cases filed before this release** carry no answer (`consumerWithdrawal:
  null`) and are treated as ordinary returns. Classifying them needs the
  Organization, which a migration may not read, so the hourly background
  task classifies the open ones.
- **A refund by default.** The settlement form starts on **Refund money**, to
  the order's own payment method (`defaultRefundPaymentMethodId` in the
  settlement prefill). The method is chosen by name from the shop's payment
  methods, with the order's own listed first and marked; when that list
  cannot be read, the form falls back to a field for the method's id. Credit,
  replacement and repair stay visible but cannot be chosen until the
  consumer's consent is on record, and the settlement refuses them with
  `422 RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED` (`details.resolution`
  names the one refused). The prefill names them in `consentRequiredFor` and keeps
  every resolution in `resolutionOptions`. Company returns and complaints are
  unaffected.
- **Another payment method needs the customer's consent.** The refund goes back the
  way the order was paid. By another payment method it is refused with
  `422 RETURN_REFUND_METHOD_CONSENT_REQUIRED` until the customer's own consent is on
  record: given with the withdrawal in the store, or recorded by an operator with its
  date and source (*Account for the refund*, which the form shows below the method).
  For an order paid by bank transfer every bank transfer method is the same way. The
  order's own method is always accepted, also after it was deleted. For an order paid
  in cash it means that the money is handed back in person, and the form says so: a
  transfer needs the consent. The prefill lists the methods that need none in
  `refundMethodsWithoutConsent`. A settlement that was begun is finished without a new
  check. The audit entry (`return.settled`) records `consumerWithdrawal: true` and
  `refundMethodDiffers`.
- **The method has to exist.** On any case, an id that names no payment method is
  refused with `422 RETURN_REFUND_METHOD_UNKNOWN`.
- **A credit limit only for an order paid by one.** A credit-limit payment method is refused as
  the refund method of a consumer withdrawal with `422 RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE`
  unless the order was paid by a credit limit, whatever consent is on record. The settlement form
  does not offer it then. Company returns and complaints are unaffected.
- **Recording the consumer's consent.** The consent normally reaches the shop by
  e-mail or telephone. An operator with `returns:write` records it in the
  **Consumer withdrawal** panel of the case: what the consumer agreed to
  (credit, a replacement or a repair), when (not in the future, not before the
  case was filed), and an evidence note of up to 2000 characters, for example
  *"Customer's e-mail of 10 Nov 2026, ticket #123"*. The settlement then accepts
  that resolution, and still refuses the other two. Recording it again replaces
  the earlier one. **Revoke consent** removes it after a confirmation, which
  says what is lost: the evidence note is deleted, while the history keeps that
  the consent was recorded and revoked. Both are audited
  (`return_case.alternative_consent.record` and `.revoke`) with the operator as
  the actor; the entry holds the resolution, the moment and the source, not the
  evidence note, which stays on the case. Once the case is settled its consent
  is frozen: both answer `409` (`details.code: 'consent_frozen'`). A case in a
  **terminal status** of the configured workflow (`rejected`, `cancelled`, or
  any status an operator marked terminal) can never be settled, so its consent
  is closed too: both answer `409` (`details.code: 'case_closed'`), nothing is
  written, and the panel shows the consent on record read-only, with no
  actions. The time the consent was given is shown in the operator's browser
  time zone, which is named beside it. A case that is
  not a consumer withdrawal answers `422` (`details.code:
  'not_consumer_withdrawal'`).

### Mark a return as a consumer's withdrawal {#withdrawal-mark}

The withdrawal function is not offered to a company account, and a statement can also come by
e-mail or letter. The platform cannot know of it, so an operator with `returns:write` says it on
the case: **Mark as a consumer withdrawal** on the case card asks for the day the statement was
received and a reason (up to 2000 characters). Whether the customer has the right to withdraw is
the shop's to judge.

- **From then on the case is a consumer's withdrawal** (`consumerWithdrawal: true`), as if the
  withdrawal function had filed it: it has the refund deadline, it is listed under *Refunds due to
  consumers*, the bell rings for it, and a credit, a replacement or a repair needs the consumer's
  consent. A withdrawal from the whole order refunds the delivery and the payment surcharge by
  default when the statement came within the withdrawal window.
- **The day** is counted in `returns.time_zone` and may be after the return was filed. It is refused
  in the future and before the order was placed (`422`, `details.code` `received_in_future`,
  `received_before_order`). The deadline counts from it. Whether goods are
  expected is judged as with the withdrawal function, at the moment of marking. *Set an earlier date
  received* is not offered: the day changes with the mark (`withdrawal_marked`).
- **Change the day or reason** corrects the mark. **Undo the mark** makes the case an ordinary
  return again and deletes the reason, the day, the consents and the account number of the refund.
- **Which cases.** Not a complaint (`422`, `mark_not_a_return`) and not a case that already is a
  consumer's withdrawal (`422`, `already_consumer_withdrawal`). Once the case is settled or money has
  moved for it the mark can no longer change (`409`, `mark_frozen`, or `RETURN_SETTLEMENT_UNFINISHED`
  while a settlement is not finished), nor on a closed case (`409`, `case_closed`).
- **No e-mail is sent** because of the mark, and the buyer does not see who made it or why.
- **The case** reports it as `withdrawalMark`. Anonymising the customer's account clears the reason.
  The day stays, as a date alone, because the settlement and the consents count from it, and so does
  the date by which to refund. Nothing more can be marked on such a case (`409`, `personal_data_erased`).

### The withdrawal function

A consumer can withdraw from the contract on their own, without an operator
(Directive 2011/83 art. 11a, inserted by Directive (EU) 2023/2673).

- **Who.** Only the account that placed the order, and only for an order placed
  while its Organization was personal. It stays theirs after the Organization has
  become a company or the account has moved to another Organization, and it needs
  no organization permission. It does not depend on the sales channel the request
  comes from. After such a move the account still opens, answers and cancels the
  withdrawal it sent, although its list of returns does not name it. Anybody else
  is answered `404`, as for an order that does not exist.
- **Not in a support session.** An administrator signed in as the customer sees
  the page but can neither send the statement nor cancel it: `403
  RETURN_WITHDRAWAL_CUSTOMER_ONLY`. A return they file for the customer with the
  ordinary form is an ordinary return, without a statement.
- **Where in the store.** The page of the order has a button *Withdraw from contract
  here*, the order confirmation e-mail has the same one, and the footer leads to
  `/withdraw`, where the customer chooses the order. A visitor who is not signed in
  signs in first and comes back to the form. The footer's link is shown to customers
  with a personal account, and to visitors while the shop lets people register
  without a company or has a customer with a personal account. The last can take five
  minutes to show. After a withdrawal the page of the order shows to who sent it when they did, the
  status of the case and a link to it. A CMS page with the address `/withdraw` is no longer shown:
  give it another one.
- **Three steps, without JavaScript.** The form (the whole order or some products,
  the name, the e-mail address, and the account of the refund where it is needed),
  a summary with the button *Confirm withdrawal*, and a receipt with the date and
  time of the server. Nothing is sent before the confirmation. The labels are texts
  of the storefront (`storefront/lib/i18n/messages/withdraw.ts`); the law names the
  two of the buttons, so change them only to words that say the same.
- **When.** From the moment the order is placed until the end of the period
  described above, also before the order is completed. `GET` answers `available`
  and, when it is `false`, a `reason`, with the dates, the lines that are left and
  the name and e-mail address the form starts with.
- **What is stored.** The confirmed statement: the server's date and time, the
  name and e-mail address the consumer gave, the order number, and either the
  whole order or the lines and quantities. It opens an ordinary return case, marked
  as a consumer withdrawal. No reason is asked for; one may be given. When
  something of the whole order cannot be returned, the statement names the lines
  that can, and `notIncludedLines` and the e-mail say what was left out.
- **Sent twice.** A repeated `submissionId` answers the first statement, with its
  first date and time: one statement, one case, one e-mail. The same id with other
  content is refused with `422 RETURN_WITHDRAWAL_SUBMISSION_ID_USED`.
- **At most 10 confirmations an hour** from one account. The refusal,
  `429 RETURN_WITHDRAWAL_RATE_LIMITED`, says when to try again. A repetition of the
  account's own statement — the same `submissionId`, for the same order, with the same
  content — still gets its statement back after the limit, and is not counted: it sends no
  e-mail. Any other request is counted as before, so the limit tells a caller nothing about
  another account's ids.
- **The returns form counts too.** A return the same account files with the
  ordinary form while it could withdraw is a withdrawal statement as well, and
  needs no reason either. A colleague's return is still settled as a consumer
  withdrawal, but it is not a statement and gets the ordinary confirmation.
- **The acknowledgement** repeats the statement with its date, time and time zone.
  It goes to the address in the statement and, when the account has another one,
  to that address too, so a mistyped address does not leave the consumer without
  proof. When it cannot be sent, the hourly `returns-housekeeping` pass tries it again at
  every pass during the first day after the statement, then once a day, until it is sent
  or the address is erased. After the fifth failure the administrators get a bell entry,
  once, or, when nobody can get one, the server log has a warning. A pass takes at most
  200 statements, the oldest first. Sent days late, it still states when the statement
  was received, not when it is sent.
- **On the case** the card *Confirmation of the withdrawal* says when the acknowledgement was
  sent, or, until it is, how often it was tried, when last, why it failed, and whether the
  address was erased; the operator's view of the statement carries it as
  `acknowledgementDelivery`. **Send the confirmation again** (`returns:write`,
  `POST /api/v1/admin/returns/:id/withdrawal-acknowledgement/send`) tries it once through
  the same send as the pass, one try at a time, so two presses at once send one message; the audit
  log records it as
  `return_case.withdrawal_acknowledgement.send`, with whether it went out and never the
  address. When it cannot go out, **Show the text to send yourself** (`returns:read`,
  `GET …/withdrawal-acknowledgement/text`) gives the acknowledgement in the statement's
  language to copy or print, for the shop to send itself. It is the text that comes with the
  platform, not one the shop edited. **If you change its text,
  keep everything it states**: the law asks for the content of the withdrawal and
  the date and time it was received.
- **Cancelling.** The customer may cancel the case as any other, with **Cancel the
  withdrawal** on the page of the case, behind a confirmation that says the withdrawal then
  no longer counts and a new one is possible only within the withdrawal period. The page
  offers it exactly while `POST /api/v1/returns/:id/cancel` takes it: the customer's case
  read (`GET /api/v1/returns/:id`) carries `customerCancellable`, true for the filer while
  no settlement is under way and the workflow has a step to *Cancelled* — never in a support
  session on a withdrawal statement. They get an
  e-mail that the contract stands, and may withdraw again while the period runs;
  that takes a new `submissionId`. The statement stays as evidence. **The shop
  should not cancel a withdrawal on its own**: the consumer's statement is
  effective without the shop's consent. An operator can still do it, for example
  at the customer's request, and the e-mail then says that the shop did.
- **Personal data.** Erasing a customer's personal data clears the name and the
  e-mail address of the statement, the comment sent with it, and that address in the log
  of sent e-mails unless another account uses it. The account number of the refund goes
  too, unless a transfer can still follow (see *The account of the refund*). The rest is
  kept as the shop's evidence.
- **`returns.enabled` switched off** takes the function away with the module. A
  shop that sells to consumers online must then provide it another way.

### The account of the refund {#refund-account}

A consumer's payment goes back the way it came, unless the consumer expressly
agreed to another way (Directive 2011/83 art. 13(1)). Some payments cannot go
back that way. So the withdrawal form may ask for a bank account number and for
the consent to a refund by bank transfer:

| The order was paid | The form asks for |
| --- | --- |
| By bank transfer | The account number; no consent is needed |
| By cash on delivery, or through a gateway that cannot refund | The account number and the consent |
| Through a gateway that refunds, or from a credit limit | Nothing |

While the payments module is off, the form asks for both. `GET
/api/v1/orders/:orderId/withdrawal` answers it in `refundDetails`.

When no payment is recorded for the order yet, by the rule the settlement uses, the
form does not say that money comes back. It says that the shop has not recorded a
payment and that the customer can still give an account number, in case a transfer
is on its way. The number stays optional. The same answer says so in `nothingPaid`.

- **Nothing here holds a withdrawal back.** Both are optional. A number that is not
  valid is not kept; the withdrawal is accepted, and the answer and the
  acknowledgement e-mail say that the number was not kept and that the customer
  should contact the shop. The e-mail names the shop's customer service address, or
  its main one, and its telephone number, as set under **Settings → Shop**.
- **What is a valid number.** An IBAN of any country, checked by its check digits, or
  a Polish number of 26 digits.
- **What the customer gives by e-mail or telephone** an operator with `returns:write`
  records in the **Consumer withdrawal** panel of the case: the number and, if it was
  given, the consent with its date and an evidence note. The consent belongs to the
  number it was given for: another number without a new consent has none, and
  **Delete the number and the consent** removes both. A number is recorded or changed
  only while a refund is owed or can still be: the withdrawal is not settled yet and
  the case is not marked as owing nothing, or its refund is one a person sends and is
  not marked as paid out yet. Anywhere else the panel offers no number, and the API
  answers `409`, code `no_refund_owed`; **Delete the number and the consent** still
  works.
- **Who sees the number.** Everybody who may read the case, and the customer, see its
  country and its last four characters. **Show the whole number** needs
  `returns:write`, and the audit log records who read it and on which case. A colleague
  of the customer sees neither the number nor the consent.
- **How long it is kept.** The number is deleted 30 days after the case was closed and
  its refund was made, whichever is later. A refund that a person sends counts as made
  when an operator confirms the payout (**Mark as paid out**): until then the number
  stays, and it stays again when the confirmation is taken back. It also stays while a
  refund through a gateway waits or has failed. When and how the consent was given is kept with the
  case. The shop's bank statement is the proof of the transfer, not this number. When the
  hourly pass cannot delete a number that is due, it tries again at the next pass, and the
  administrators who may read returns get a bell entry for the case, once.
- **After the customer deleted their account.** The number stays until 30 days after the refund is
  paid out, and only where a transfer can still follow: the withdrawal is not settled yet and the
  case is not marked as owing nothing, or its refund is one a person sends and is not marked as paid out yet, or it was paid out less than 30
  days ago. On every other case the number goes with the rest of the customer's data: the case ended
  without a refund, was settled another way, or nothing is owed. Their name, address and notes go at
  once in every case, and so does the digest of their confirmation. The 30 days count from the
  payout alone, whether the case is closed or not. A case that ends with nothing to pay out loses the
  number at the next hourly pass, and so does a case whose payout is more than 30 days old. A case
  marked as owing nothing, because no payment was recorded for the order, loses the number at once,
  or at the next hourly pass if it is marked later; if the money arrives afterwards, the number does
  not come back and you ask the customer for it. The pass finds such numbers by the state of the
  case, also after the module was off.
- **On such a case nobody can add or change the number**, even while money is still owed:
  `409 INVALID_TRANSITION`, code `customer_erased`. The case shows that the customer deleted their
  account and until when the number is kept, or *until 30 days after the refund is paid out* while
  the payout is still to come. **Delete the number and the consent** still works. You can still make
  the transfer and mark the refund as paid out without recording a number.
- **The name for the transfer** goes with the customer's data. The order keeps its addresses when the
  account is anonymised, so the recipient's name on the order is the name for the transfer, and the
  case says so. If the account belonged to somebody else, ask the customer.
- **Taking back an old payout confirmation.** On such a case whose number is already gone, **Take back
  the confirmation** asks first and says that the number is no longer on the case: to send the refund again, ask
  the customer for it.
- **The customer is told.** When a refund is still owed to a customer, the dialog that deletes their
  account tells the operator to say that the number is kept until 30 days after the payout. The
  dialog asks `GET /api/v1/admin/returns/customer-accounts/:customerAccountId/refund-accounts-kept`
  (`returns:read`), which counts the cases that would keep their number if the account were erased
  now. An operator who may not read returns does not see this note.
- **Two things at once.** Erasing an account locks its cases and their refunds before it decides.
  A settlement, or a payout being confirmed or taken back, either finishes first, and the erasure
  decides on its result, or waits for the erasure. If the erasure kept a number for a settlement
  that then needed none, the next hourly pass clears it.
- Numbers cleared before the upgrade to this behaviour do not come back. For a transfer still owed
  on such a case, ask the customer for the account number; the case does not take it, and the
  transfer can be marked as paid out without it.

## Returnable products

No product is returnable until somebody marks it. While private customers can order and no
product is marked, nobody can withdraw from a contract in the shop, and the empty list of
returns and *Statuses* say so. Private customers can order when one of them has an account or
an active sales channel lets people register without a company.

Whether a line may be returned is decided by the product's **Returnable** flag
as it stood when the order was placed — the Orders module records it on each
order line at placement, and later changes to the product do not reach orders
already placed. The flag is set on the product in the catalogue (the Catalog
module's page describes it, including how to set it for many products at once
through **Bulk edit**).

- **Per-line answer.** `GET /api/v1/orders/:orderId/returnable` gives each line
  `returnable` (always present) and, for a line that may not be returned,
  `notReturnableReason: 'product_not_returnable'`. A line of an order placed
  before the flag was recorded carries no recorded value and **counts as
  returnable**.
- **`eligible` answers for return-kind cases only.** The order-level verdict
  is, in this order of precedence: `order_not_completing`, `fully_returned`,
  then `no_returnable_lines`. `eligible: false` with
  `reason: 'no_returnable_lines'` means the order still has quantities left
  but none of them on a returnable line: **no return can be opened, but a
  complaint still can.**
- **A return naming a non-returnable line is refused.** `POST /api/v1/returns`
  with `kind: 'return'` answers `422 RETURN_LINE_NOT_RETURNABLE` when any
  requested line was recorded as not returnable, with `details.productName`
  (the first such line), `details.orderItemIds[]` and `details.lines[]`
  (`orderItemId`, `productName`) naming every such line. Nothing is written.
- **Complaints are never restricted** by the flag: a `complaint` may name any
  line of the order. **Nothing is refunded for a non-returnable line by
  default**: such a complaint line is stored with an approved refund of `0`,
  while its default refund stays the amount paid — the most the operator may
  approve. The admin case view marks the line **Not returnable at purchase**
  and the settlement form starts from `0` for it, so a refund or credit for it
  happens only when the operator enters an amount. The case detail gives each
  line `returnableAtPurchase` (`true`, `false`, or `null` for a line placed
  before the value was recorded).
- **Duplicate lines are summed.** When a request names one order line more
  than once, the quantities are added up per order line and that total is
  checked against the line's remaining quantity, for both kinds; a total above
  it is refused with `422 RETURN_QUANTITY_EXCEEDS_RETURNABLE`. The entries
  are still stored as sent.
- **Order of the checks.** A line that does not belong to the order
  (`details.code: 'unknown_line'`) is reported before any quantity error, the
  quantity check runs before the reason check (`unknown_reason`, or
  `RETURN_REASON_INACTIVE` for a reason that was switched off), and
  returnability is checked last. Cases opened before a product was marked not
  returnable are never re-evaluated.

**On upgrade, every existing product is not returnable.** The flag defaults to
off, so lines of orders placed after the release are not returnable until the
product is marked returnable in the catalogue — select the products on the
product list and use **Bulk edit → Returnable → Yes — returnable**. Orders
placed before the release are unaffected: their lines carry no recorded value
and stay returnable.

## Orders paid by a related payer {#orders-paid-by-a-related-payer}

The order context `returns` reads carries `payerOrganizationId`. A credit resolution on a case
about an order paid by a related payer (the *Related payers* module) credits the **payer** —
`payerOrganizationId ?? organizationId` — because the payer was invoiced. Who may open and act on
the case is unchanged: the buyer's Organization; the payer cannot open a return on an order it
pays for.

## In the audit log

A return case is an Organization's record, and the platform-wide audit log is read
by everybody holding `audit_log:read` whatever Organizations they may see. So the
case's entries name and count, and hold no amount and no free text:
`return.settled` records the resolution, the currency, the settlement state and
the correction's outcome, with the lines and charges it concerns by id or kind,
each reduced line's deduction kind, and the debit note's outcome and id;
`return.status_changed` records the status and whether a reason was given;
`return_case.corrective_invoice.record` records the outcome a complaint's
waiting, failed or 0.115.0 `not_due` correction moved to, with the refund and the correction by id
and whether the order's invoice or an operator issued it;
`return_case.debit_note.record` records a debit note issued from the case, the
outcome before and the note's id;
`return_case.refund_payout.record` records whether a refund's payout is confirmed, before
and after, and the refund's id;
`return_case.withdrawal_received_at.set` records when a withdrawal was received, before and
after, never the note, and `return_case.reimbursement_exclusion.set` whether the case is
outside the refund deadline, never the reason;
`return_case.consumer_withdrawal.classify` records whether an earlier return was found to be a
consumer's withdrawal, `return_case.consumer_withdrawal.mark` that an operator marked one, that a
reason was given and whether the day changed, never either of them, and `.unmark` that the mark was
undone and the names of the fields cleared with it. The
amounts are on the case and its refund. A reason given with a status change is
passed to the status events that change emits and
is not recorded anywhere else. Marking a parcel
refused, or clearing the mark (`return_case.delivery_refused.set`), records the
mark before and after; a request that changes nothing records nothing. Choosing a return delivery method
(`return_case.select_delivery_method`) records the method's id and who bears the
cost, never the cost, which is on the case. Entries recorded before this change keep
what they were written with.

A complaint without a platform order settled outside the platform records
`offPlatform: true` and whether a note was given, never the note. Filing a case
(`return_case.create`), adding a file and changing a clause are recorded without the
customer's or the clause's text. Erasing an account's data
(`return_case.erase_personal_data`) records the number of cases and files, the
names of the fields erased, and how many cases kept the account number of a refund
(`refundAccountsKept`), never the number.

The account of a consumer's refund (`return_case.refund_account.record`, `.clear` and
`.read`) is recorded by whether there is a number and whether it is another one than
before, and by when and through whom the consent was given: never the number or the
evidence note. `trigger` says whether an operator deleted it or its time ran out.

A guest's writes are recorded with `by: 'guest'` and no actor: filing
(`return_case.create`, with the guest session's id), a comment through the tracking link
(`return_case.comment.add_by_guest`, with the comment's length, never its text) and a
file (`return_case.attachment.add`). *Send a new tracking link*
(`return_case.tracking_link.reissue`) records the link's version numbers, never the
link. Erasing a guest's data (`return_case.guest_data.erase`) records whether it was the
retention period or a request, the number of files and the names of the fields erased.
No entry holds a guest's e-mail address, name, phone, address, comment or link.

Each entry is written by the Command Bus together with the write it records, so a write
that is refused or fails records nothing. An administrator's entry names the administrator
and carries the request's IP address and user agent. A customer's own write — filing a case,
cancelling it, choosing a return delivery method — names the customer and carries neither.
A settlement records two entries: the case's `return.status_changed` into `resolved`, and
`return.settled`. One that moves money records `return.settlement_decided` before it, and
`return.settlement_decision_dropped` with the `cause` when the decision is dropped; both hold
ids and codes, never an amount or a reason. On a case an earlier version left behind the
entry has `earlierAttempt: true`, and `resolutionStatedByOperator: true` when the operator
named here said how it was settled.

## Cross-module interfaces

The order screen's sidebar lists the order's returns and complaints, each with its status and a link
to its page, for an operator with `returns:read`. It is the module's contribution to the admin zone
`order.detail.sidebar`.

The module reads/affects other domains only through documented ports, never
internal imports:

- `OrderReadPort.findByIdForCustomer` (orders) — whether the buyer may read the
  order a case is opened for (their own, or a colleague's with
  `orders.view_organization`).
- `OrganizationPermissionPort` (organizations) — `returns.create` and
  `returns.view_organization`, asked per request.
- `OrganizationDetailsPort.findById` (organizations) — whether the case's
  Organization is personal, read once when a return is filed.
- `OrderReturnContextPort` (orders) — paid-per-line amounts + completing-status
  time, the order's payment method, and each line's `returnableAtPurchase` (`true`/`false` as recorded at
  placement, `null` for an order placed before it was recorded). Orders reports
  the fact; the policy for `null` — returnable — is this module's. It also
  reports the order's delivery cost and payment surcharge.
- `OrganizationDetailsPort` (organizations) — whether the order's organization
  is a personal one (B2C), which decides whether a withdrawal refunds the
  delivery and the surcharge.
- `CatalogReturnableReadPort` (catalog) and `PersonalOrganizationReadPort` (organizations) —
  whether any product is returnable and whether a private customer exists, for the warning
  that nobody can withdraw.
- `PaymentRefundPort` (payments) — issue the refund, answer `pending_manual`
  where no PSP integration exists, say with `moneySent` that nobody has to send
  the money, or refuse when the gateway that took the
  payment is switched off.
- `WithdrawalFunctionReadPort` — published by this module: the address of the withdrawal form
  of a consumer's order, for the order confirmation e-mail.
- `PaymentRefundRouteReadPort` (payments) — how the order's payment can be given back,
  for the withdrawal form; asked only while payments is on.
- `CorrectiveInvoicePort` (invoices) — create a `correction` invoice, or answer
  that none is due because the order carries no invoice to correct. A
  consumer's completing withdrawal also names the delivery and surcharge it
  refunds (`charges`).
- `DebitNotePort` (invoices) — check and issue the debit note of a case's
  damages; optional: without `invoices` the note waits (see *Fee or damages
  withheld on a return line*).
- `CreditTopupPort` (credit_limits) — credit the organization grant.
- `PaymentRefundRecordReadPort` (payments), `CreditTopupReadPort` (credit_limits)
  and `IssuedCorrectionReadPort` (invoices) — what an unfinished settlement
  already did; each is asked only while its module is on.
- `UnfinishedSettlementReadPort` — published by this module: the case of an order
  whose settlement was started and not finished.
- `ShipmentService` (shipments) — optional replacement outbound shipment.
- `TransactionalEmailSender` (transactional_emails) — every e-mail of this module.
- `CustomerAccountReadPort` (customer_accounts) — the filer's address and name.
- `AdminUserReadPort` (admin_users) — the authorizer's name and the administrators
  the new-case bell entry goes to; `PermissionReadPort` (admin_roles) — which of
  them hold `returns:read`.
- `AdminNotificationRecordPort` (admin_notifications) — the bell entries, only
  while that module is present.
- `AdminI18nTranslatePort` (_i18n) — the CSV export's *former administrator* and
  *unknown* in the administrator's language.
- `ObjectStoragePort` (assets_library) — the attachments' bytes, stored privately.
- `CatalogProductAvailabilityPort` (catalog) — whether a product named on a
  complaint without an order exists on the channel, and its name.
- `TransactionalEmailStatePort` (transactional_emails) — whether the confirmation
  e-mail is switched on, so the storefront promises it only then.
- `AdminTenantScopePort` (organizations) — whether an administrator may see every
  organization's cases, which decides who gets the bell entry for a guest case.
- The platform's cursor seal — signs the guest verification and tracking links with
  the session secret, so the platform stores no link.

## Uninstalling {#uninstalling}

A soft uninstall (`module:uninstall returns`) keeps every table, so the attachments and
their files stay and come back with a re-install.

A hard uninstall (`module:uninstall returns --hard`) reverts the module's migrations and
drops `return_case_attachments`. **The files those rows pointed at stay in object storage:
the uninstall deletes none of them.** Before the tables are dropped it logs, for each
storage backend that holds any, how many files remain under the key prefix `returns/`, how
many of them are unclaimed uploads, and a few example keys. A customer's file is stored as
`returns/<organizationId>/<attachmentId>`, a guest's as `returns/guest/<attachmentId>`.

To remove the files, do it by hand, and **only after a hard uninstall has finished**. Until
then the rows still refer to the files, and the files of a soft-uninstalled module come back
with it. Each line of the log names the backend to look in:

- `local` — the `returns/` directory under the media library's base directory (setting
  `assets.local.base_dir`, default `var/assets`, relative to the backend's working
  directory).
- `s3` — the objects whose key starts with `returns/` in the bucket set in
  `assets.s3.bucket`. The setting `assets.s3.prefix` is not applied to these keys.
- `gcs` — the objects whose name starts with `returns/` in the bucket set in
  `assets.gcs.bucket`. The setting `assets.gcs.prefix` is not applied to these names.

The media library's own files are never stored under `returns/`, so removing that prefix
removes nothing else.

## Schema

Migration `20260625T144227_returns_init.ts` creates `return_cases`, `return_case_items`,
`return_case_comments`, `return_statuses`, `return_status_transitions`,
`return_reasons`, `return_delivery_methods`, `refunds`, `return_shipments`,
`return_case_attachments`, `return_list_saved_views`, and the
`return_cases_rma_seq` sequence.

Migration `20261108T023047_returns_consumer_withdrawal.ts` adds the consumer
withdrawal's columns to `return_cases` (`consumer_withdrawal`, the consent
columns, and the facts of the reimbursement deadline) and creates
`return_withdrawal_statements`. It touches no other module's table, so it
leaves existing cases unclassified.

Migration `20261108T125405_returns_case_charge_refunds.ts` adds four columns to
`return_cases`: `default_delivery_refund`, `approved_delivery_refund`,
`default_surcharge_refund` and `approved_surcharge_refund`, each `0.00` by
default. Existing cases keep `0.00`.

Migration `20261113T145001_returns_authorizer_status_notifications.ts` adds
`return_cases.authorized_by_admin_user_id` and
`return_statuses.notify_customer_on_entry` (`false` for every status), and fills
the authorizer of already authorized cases from the newest authorizing entry of the
kernel's audit log that names an administrator.

Migration `20261113T155433_returns_off_platform_complaints.ts` makes
`return_cases.order_id` nullable — a case without an order must be a complaint with
a purchase date — and adds the purchase, contact, return address, accepted clauses,
resolution note, submission key and erasure columns. `return_case_items` gets a
nullable order line and product and a `serial_number`; `return_case_attachments`
gets the organization, the customer, the type, the file's name, type and size, where
it is stored and when an unfiled upload expires; the organization of existing
attachments is filled in from their case. It creates `return_case_clauses`. Rolling
it back is refused while a case without a platform order exists.

Migration `20261116T104415_returns_guest_complaints.ts` makes
`return_cases.customer_account_id` nullable — a case without an account is a guest's
complaint without a platform order and never carries an organization — and adds the
guest session that filed it, when its address was verified and the tracking link's
version. `return_case_comments` gets `author_guest`; `return_case_attachments` gets the
guest session that uploaded a file and `uploaded_by_guest`. It creates
`return_guest_verifications`, one row per link requested, which becomes the guest
session once redeemed and holds only a hash of the session token. Rolling it back is
refused while a guest case exists.

Migration `20261221T093810_returns_case_delivery_refused.ts` adds
`return_cases.delivery_refused`, `false` for every existing case (see *A parcel
refused and never delivered*). Rolling it back drops the column and the marks.

Migration `20261226T091959_returns_case_language.ts` adds `return_cases.language`, the
language of a guest's case, `null` for every existing case. Rolling it back drops the
column.

Migration `20261221T133825_returns_deduction_kind_and_debit_note.ts` adds
`return_case_items.deduction_kind` (`fee` or `damages`), `deduction_amount` and
`deduction_reason`, and `return_cases.debit_note_outcome`, `debit_note_id` and
`debit_note_number`, all `null` for every existing row (see *Fee or damages
withheld on a return line*). Rolling it back drops the six columns, with the
kinds, reasons and outcomes recorded; the debit notes stay in `invoices`.

Migration `20261226T082347_returns_settlement_decision.ts` adds
`return_cases.settlement_decision` and `settlement_decided_at`, `null` for every
existing case, and `filed_before_decisions`, `true` for the order cases open at the
upgrade (see *A settlement started and not finished*). Rolling it back drops the
three: finish open settlements first.

Migration `20261226T165000_returns_refund_correction_replaced.ts` adds
`refunds.correction_replaced_by_number` and `correction_replaced_by_date`, `null` for
every existing refund, and the outcome `replaced`. Rolling it back drops both columns
and records `not_requested` for the refunds whose correction was replaced.

Migration `20261227T180000_returns_refund_account.ts` adds
`return_cases.refund_account_number`, `refund_account_rejected` and the
`refund_method_consent_*` columns, all `null` for every existing case (see *The account
of the refund*). Rolling it back drops them, with the numbers and consents recorded.

Migration `20261227T182000_returns_refund_payout.ts` adds `refunds.payout_due`, `true` for
the existing refunds left as `pending_manual`, and `paid_out_at` and
`paid_out_by_admin_user_id`, `null` for every existing refund (see *A refund that a person
pays out*). Rolling it back drops the three columns, with the confirmations.

Migration `20261227T193000_returns_reimbursement_deadline.ts` adds
`return_cases.withdrawal_received_note`, `reimbursement_excluded_at`,
`reimbursement_excluded_reason` and `reimbursement_excluded_by_admin_user_id`, `null` for
every existing case, and fills when the goods and the proof of sending arrived for the
returns still open, from their shipments (see *The deadline to refund a consumer*). Rolling it
back drops the four columns, with the reasons.

Migration `20261229T001718_returns_withdrawal_mark.ts` adds `return_cases.withdrawal_marked_at`,
`withdrawal_mark_reason` and `withdrawal_marked_by_admin_user_id`, `null` for every existing case (see
*Mark a return as a consumer's withdrawal*). Rolling it back drops them: a case marked since stays a
consumer's withdrawal, and the mark can no longer be undone.

## When organizations are merged {#when-organizations-are-merged}

Returns and complaints of the duplicate, with their attachments and withdrawal statements, move
to the organization that stays. See *Merging duplicate organizations* in the Organizations
documentation.
