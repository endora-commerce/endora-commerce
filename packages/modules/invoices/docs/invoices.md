---
title: Invoices
description: VAT invoices, proformas and corrective invoices issued against orders, with PDFs rendered from document templates
---

# Invoices (`invoices`)

Issues VAT invoices, proformas and corrective invoices against an Order, and
renders their PDFs on demand from the invoice document template. ERP-imported
sale documents (`origin: erp_import`, including `wz` dispatch notes) are listed
beside them.

## Public surface

Admin routes are gated by the module's own codes: `invoices:read` for reading
and downloading, `invoices:write` for issuing, regenerating and e-mailing.

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `GET /api/v1/admin/invoices` | admin (`invoices:read`) | List with `filter[status]`, `filter[kind]`, `filter[orderId]`, `filter[orderNumber]`, `filter[salesChannelId]`, `filter[issuedFrom]` / `filter[issuedTo]`, `filter[totalMin]` / `filter[totalMax]`; default limit 50, capped at 200; newest first, paged by the opaque `pagination.cursor` passed back as `?cursor=` |
| `GET /api/v1/admin/invoices/:id` | admin (`invoices:read`) | Invoice detail |
| `GET /api/v1/admin/invoices/:id/pdf` | admin (`invoices:read`) | Download the PDF, rendered on demand |
| `GET /api/v1/admin/orders/:orderId/invoices/email-on-issue` | admin (`invoices:write`) | Whether issuing a document for the order e-mails it to the customer (`invoices.email.send_on_issue` of the order's sales channel): `{ data: { enabled } }` |
| `POST /api/v1/admin/orders/:orderId/invoices` | admin (`invoices:write`) | Issue a VAT invoice or a proforma (`kind`, optional `saleDate`, `paymentDueDate`); `201` with the invoice and the e-mail outcome |
| `GET /api/v1/admin/orders/:orderId/proforma-on-order` | admin (`invoices:read`) | What the seller's data lacks (`missing`: `tax_id`, `company_data`, `bank_account`) when the shop issues proformas by itself and issued none for the order, or `null` |
| `GET /api/v1/admin/orders/:orderId/deferred-invoice` | admin (`invoices:read`) | The order's automatic VAT invoice that waits for a return (`returnCaseId`, `returnReference`, `since`), with why it was refused once no return is in the way (`refusalCode`), or `null` |
| `POST /api/v1/admin/invoices/:id/regenerate-pdf` | admin (`invoices:write`) | Re-run the render to surface a template error; stores nothing |
| `POST /api/v1/admin/invoices/:id/send-email` | admin (`invoices:write`) | (Re)send the invoice e-mail, optionally choosing `mode` (`attachment` / `link`) |
| `GET /api/v1/admin/debit-notes` | admin (`invoices:read`) | List the debit notes, with `filter[orderId]` and `filter[returnCaseId]`; default limit 50, capped at 200; newest first, paged by `pagination.cursor` (see *Debit notes*) |
| `GET /api/v1/admin/debit-notes/:id` | admin (`invoices:read`) | Debit note detail |
| `GET /api/v1/admin/debit-notes/:id/pdf` | admin (`invoices:read`) | Download the debit note's PDF, rendered on demand |
| `GET /api/v1/orders/:id/invoices` | customer | The ready invoices of an order the customer may see |
| `GET /api/v1/orders/:id/invoices/:invoiceId/pdf` | customer | Download one of them; `404 NOT_FOUND` until it is `ready` |
| `GET /api/v1/orders/:id/debit-notes/:noteId/pdf` | customer | Download the debit note a return of the order was settled with; the order's own access applies, as for its invoices |
| `GET /api/v1/orders/:id/transfer-details` | customer | How the buyer pays an order they placed with a bank transfer (see *Transfer details for the buyer*); `null` when it awaits no transfer of theirs |
| `GET /api/v1/account/organization/invoices` | customer | The Organization's ERP-imported sale documents, with their attachments |
| `GET /api/v1/orders/:id/invoice` | customer | Single-invoice download, registered by `orders`: the order's newest `ready` document of kind `invoice`, rendered from the invoice template. A proforma or a correction is never served here, so `404 INVOICE_NOT_READY` until an invoice is `ready`. Every other document is at `…/invoices/:invoiceId/pdf` |

## Generation flow

An invoice is issued by an operator, or automatically: when an order reaches
the status named in `invoices.auto_issue.trigger_status` (empty by default,
which means manual issuance only), the subscriber on `order.status_changed.v1`
(`services/auto-issue-reactor.ts`) issues one VAT invoice per order. It is
idempotent and best-effort: a failed automatic attempt is logged and leaves
manual issuance available. Issuance snapshots the order's lines into
`invoice_lines`, draws the number and emits `invoice.issued.v1` (a correction
emits `invoice.corrected.v1`). With `invoices.email.send_on_issue` on (off by
default) the document's e-mail goes out (`invoice_issued` for an invoice,
`proforma_issued` for a proforma, templates edited apart), carrying the PDF as an attachment or a
link to the customer panel (`invoices.email.delivery_mode`, default
`attachment`). The same setting covers the documents of a return (issue #3284): a correction, once
it has its number, goes out as *Corrective invoice issued* (`invoice_correction_issued`), and a
debit note as *Debit note issued* (`debit_note_issued`). Each is sent once: a
correction when it is issued, a debit note once its return is settled. Nothing is sent for one issued
before the upgrade. An invoice or a correction whose number the accounting system assigns follows the
setting too, and goes out when the number arrives. The debit note's e-mail links the return only for a buyer who can open it: for a
guest's order, or a colleague's return the buyer may not read, it has no link and always carries the PDF. The e-mail is written in the language of the order
(`orderEmailLanguagePort` of `orders`). For an order paid by a related payer the e-mails about an
invoice and a corrective invoice also go to the payer's members with *View orders we pay for*, when
the `related_payers` module is on; a debit note goes to the buyer alone. The e-mails that follow this setting leave from a
queue (issue #3513): `invoices.issued.email` for an invoice and a correction, `returns-notifications` of
`returns` for a debit note. When the mail server does not answer, the sending is tried again, five times in
about two and a half minutes, and a restart loses none that is queued. A process that stops between storing
the document and queuing its e-mail sends none; for a number from the accounting system, the system's next
report of it makes up for that within seven days of the document's creation. A repeated attempt leaves out
whoever was already told; only a process that stops right after the mail server took a message sends that one
twice. The setting is read anew each time. Two are sent at once, without a queue: the e-mail of an
invoice you issue by hand and one you resend, because the screen says what became of it. The PDF is not stored: every download is rendered from the
document template (see *PDF templates*).

### The issue date {#the-issue-date}

An invoice, a proforma, a correction and a debit note are dated the day it is in the
**time zone of the order's sales channel** when they are issued (`sales_channels.time_zone`),
whatever zone the server runs in. The printed issue date, the sale date when none was given, the
year and month in the number and the year whose counter gives the number are all that one day. It is
stored with the document (`issued_on`), so a zone changed later does not change it.

**Change the zone only when no document was issued that day, and not around the turn of a month or a
year.** The day in the new zone can be the one before: the next document is then dated a day before one
already issued, and around the new year it takes its number from the year that has just closed. Nothing
stops this.

- Every sales channel has its own counter. Around midnight on 31 December two channels in different
  zones are in different years for some hours, and each document takes the year of its own channel.
- The API answers the day as `issuedOn` (`YYYY-MM-DD`) beside the moment `issuedAt`, and so does
  `invoiceReadPort`. Read `issuedOn`, or `documentDayOf(document)` from `@endora-commerce/contracts`:
  the date part of `issuedAt` is the day in UTC, which may be another one.
- A document issued before 0.118.0 keeps the date it has printed, which is the day in UTC. So does an
  imported one.
- A number the accounting system gives follows that system's own clock, so it can name another day or
  month than the date the document has here.
- A document is not issued while the zone cannot be read: it would keep a wrong date and number for
  good. An unset zone is `Europe/Warsaw`.
- `filter[issuedFrom]` and `filter[issuedTo]` of the invoice list compare this day when they are given
  as `YYYY-MM-DD`, both days included, and the moment of issue when they are given as a moment.
  Anything else answers `400`.

### The languages of an invoice {#the-languages-of-an-invoice}

An invoice, a proforma and a correction are one document in up to two languages:

- **The primary language** is the language of the seller's accounting, the setting *Primary
  language of invoices* (`invoices.primary_language`, default `pl-PL`), which a sales channel can
  override. It offers Polish and English, the two languages the invoice's own texts are delivered in.
- **The second language** is the one the messages about the order are written in
  (`orderEmailLanguagePort`): the language the order was placed in or, for an order that keeps none,
  the account's when the channel offers it, else the channel's default one. A second language that
  is the primary one again, in another region too (`en-GB` beside `en-US`), is left out, and the
  document is in one language.

Both are decided when the document is issued and stored on it (`primaryLanguage`,
`secondaryLanguage`), so a later download prints the same languages whatever the order or the setting
says by then. **A correction has the names and the languages of the invoice it corrects**, never the
order's. A document issued before the two languages, and an imported one, store none and are printed
in Polish only, as before.

A line's `name` and `unit` are the primary language's, and `secondaryName` and `secondaryUnit` the
second one's. The product, the packaging unit and the payment method have the names the order kept
for its channel's languages when it was placed, never the ones they have today. The line of a product
sold in variants ends with the variant's label, `Shirt — Colour: Red · Size: M`, in the same language. An order that kept no
name in the primary language (one placed before the names were kept, or on a channel that does not
offer that language) has its one name on the invoice, as `name`, and no second one. Delivery, the
payment surcharge, the discount, the default units and the wording of a correction come from this
module's translations.

**An e-invoice or an accounting export reads `name` and `unit`**, so it carries one name, in the
primary language.

### Unit prices and line values

An invoice line carries the order line's **unit net price at up to four decimal places**
(`invoice_lines.unit_net_price`, `numeric(14,4)`), and its net value is the unit price × the
quantity rounded half-up to two places once — the order line's own net. The PDF's *Cena netto*
column shows the unit price with its significant places, up to four (0,0125), and two when the third
and fourth are zero; the value columns and the totals show two. A Polish invoice may state a unit
price this precisely: the VAT Act names the unit net price without fixing its decimal places.

### Transfer details for the buyer

After a checkout paid by bank transfer, and on the order's page until it is paid, the shop says how
to pay. It names the order's proforma when one is ready. Without one it shows the seller's account
from `invoices.seller.company_data` of the order's sales channel (`bankAccount`, with `bankName` and
`swift` when they are filled in) and gives the order's number as the title of the transfer. With no
account filled in it says that the shop sends the details. Only the person who placed the order gets
them, only while the order awaits payment and is not cancelled, and nothing else of the seller's
data is in the reply. With this module off, the shop says that it sends the details.

### What a VAT invoice records as paid, and when it is not issued

A VAT invoice records as paid what was received for the order and kept:
each captured payment attempt, less everything refunded. An order recorded as
paid with nothing captured (a confirmed bank transfer), or with `payments`
absent, was received in its stored total. An order on credit terms is unpaid by
arrangement when it is invoiced, and nothing of it is counted as paid.

What a settled return took off the amount to pay, or off the order's debt on a
credit limit, was never received, so it is taken off that total and is no refund.
For example, 1000.00 was bought on a credit limit, a return of 300.00 lowered the
debt, and the customer paid the other 700.00: the invoice states 700.00 as paid.
A return settled before 0.118.0 counts this way when the return recorded what it
took off the debt; what an older one did not record is still counted as received.

Every refund counts once, whichever way it was made:

- a refund through the payment gateway, as `payments` recorded it;
- a return settled with a **credit to the credit limit**, as the return recorded it;
- a refund that **a person sends** (a bank transfer, or one the gateway left to the shop), from the
  moment the operator marks it as paid out on the return. Until then it is owed and not counted. When the
  payment provider reports the same money too, it is counted once. A transfer settled before the
  platform recorded this counts from its settlement;
- the difference an operator recorded on the order as returned to a customer who paid more than the amount
  their returns had lowered, less what the gateway has reported of it;
- an order an operator marked as **refunded** was refunded everything that was
  received for it: its whole total when nothing was captured, and what was
  captured otherwise — a refund settled by hand, for example after the gateway
  reported an amount the payment could not record. The mark is never added to
  refunds already recorded: a gateway refund on the payment counts once.

With the `returns` module switched off, only the refunds `payments` recorded
are deducted.

An order **refunded in full before it was invoiced** — the refunds equal what
was received and cover the whole order total — is not invoiced: there is no
sale left to document. Issuing answers `422 INVOICE_ORDER_REFUNDED` and draws
no number; automatic issuance skips the order and logs the reason. An order
refunded only in part is invoiced, with what was kept as paid. The refunds of
returns and complaints settled before the invoice do not count here: their
corrections, issued straight after the invoice, document them (below).

The order's **first VAT invoice documents the sale as it was delivered**
(accountant's ruling of 2026-12-20, issue #2787): every order line at its
ordered quantity, the whole order discount, the delivery and the payment
surcharge, whatever came back before the invoice. The tax point was the
delivery, so a **return settled before the invoice** — kind *return*, settled
with a refund or a credit, whether or not the money has been paid out yet — is
documented by a corrective invoice issued straight after it, one per return
case, as for a return settled after the invoice (*Corrective invoices*, below).
An order returned in full before it was invoiced is invoiced in full and
corrected to zero, or to what was withheld as a fee. The invoice does not deduct such a
return's refund from what was paid: the correction accounts for it, and an
operator's *refunded* mark does not count it either. A replacement and a repair
change nothing. With the `returns` module switched off, no correction follows.
Invoices issued before 0.117.0 listed only the lines the buyer kept and are not
changed.

A **parcel refused and never delivered** is the exception (issue #2787). An
operator marks such a return case *Parcel refused — never delivered* before
settling it (see *Returns*). Goods that never reached the buyer were never
sold, so the first VAT invoice leaves the refused quantities off, with the
discount they carried and the delivery and surcharge the refusal refunded, and
no corrective invoice follows for them: the case's correction is *not due*, and
its refund counts as refunded on the invoice like any other. With no supply
there is no fee to charge, so a refused parcel withholds only
damages, documented on a debit note (see *Debit notes*), and the VAT invoice
charges nothing for it. Only refused cases are composed
this way; every other return is still corrected after the invoice. An order
whose every parcel was refused has no sale to invoice: issuing answers
`422 INVOICE_ORDER_REFUNDED` with `details.reason` `returned_in_full`. When the
order already has its VAT invoice, the refusal is corrected like any return,
named as a refusal (*Corrective invoices*, below).

A **proforma** is a request for payment, not a VAT document, and still lists
only what the buyer kept: each order line at its ordered quantity less what the
order's settled returns took back, a line returned in full left off, the
delivery and the surcharge less what a consumer's withdrawal refunded of them,
and the kept goods' share of the discount. It is not refused for an order
refunded in full.

An operator issues it with *Issue proforma* in the order's *More* menu, or over the
API with `kind: "proforma"`. The panel offers it while the order has neither a VAT
invoice nor a proforma and is not cancelled, and says before it issues whether the
customer gets an e-mail (`GET …/invoices/email-on-issue`). An order has one
proforma: another request answers `409 PROFORMA_ALREADY_ISSUED` with the issued
number in `details.number`, and a cancelled order `409 PROFORMA_ORDER_CANCELLED`. A
proforma always takes the shop's own number and is `ready` at once, also where a
vendor numbers the invoices.

With *Proforma for bank transfer orders* on (`invoices.proforma.issue_on_order`, per sales
channel, off by default) the shop issues it by itself for every order placed with a bank transfer,
whoever places it: the buyer, an operator or an integration. Another payment method never issues
one, also when the order is unpaid. The proforma is issued after the order is saved and before the
confirmation e-mail is written, so that the e-mail and the page after checkout name it. If it cannot
be issued then, the order stands, the buyer gets the seller's account, and an `afterCommit` handler
of `order.place` tries again (`services/proforma-on-order.ts`). An order never gets two. With
`invoices.email.send_on_issue` on, the same handler e-mails it, once: `invoices.emailed_at` holds when a document was e-mailed, and a
repeated event or a proforma an operator has already sent sends no second one. An order paid or
cancelled by then gets no proforma, and one already issued for it is not e-mailed. An order with a total
of 0 gets none. Each such order uses a proforma number, also one that is never paid.

The seller's VAT number, company data and bank account have to be filled in for the order's sales
channel. While one is missing the shop issues no such proforma and does not try again: the buyer reads
how to pay as with the setting off, the order's page says what is missing
(`GET …/proforma-on-order`), and so does a notice beside the
setting, which names the first active sales channel concerned. Once the data is filled in,
issue the proforma of an earlier order by hand.

Placing an order with the setting off writes no document. Until 0.118.0 it stored an empty `pending` proforma
with every order. Those rows stay, no invoice list shows them, and issuing the
order's proforma fills its row in.

The order's *More* menu names each PDF for what it is: *Invoice PDF* is the VAT
invoice, *Proforma PDF* the proforma.

**The delivery and the payment surcharge carry the VAT of the goods** they go
with (issue #904). The order stores how each splits over the goods' VAT rates
(see *VAT on the delivery and the payment surcharge* in the orders
documentation), and an invoice, a proforma and their PDFs list one line per rate
exactly as stored: the line's net, its rate and its share of the gross. An order
placed before this rule charged them without VAT, and every document issued for
it, now or later, keeps them on a 0 % line.

Where only the delivery or the surcharge is left at a VAT rate after a return,
that rate's VAT is counted from the gross: 5.27 at 23 % is
4.28 net and 0.99 VAT. Net × 23 % would give 0.98 and a total 0.01 off what was
paid. The other rates on the document count from the net, and so does this one
as soon as a paid product or an amount withheld on a return stands at it. **An
integration takes the VAT from `vatSummary`** (`vatAmount` of the rate) and does
not compute it from the lines' nets.

**The discount is on the goods lines** (issue #926). A line shows its unit net
price before the discount, the discount net (`discountNet`, the *Net discount*
column of the PDF and of the admin's invoice, shown only when a line has one)
and its net value after it, which is what its VAT is charged on. The nets and
the VAT per rate add up to the invoice's total with no correcting line. A
correction credits a returned unit's part of the discounted net. An order placed
before this rule took its discount off the gross: every document issued for it
keeps one discount line at 0 %, and only such orders have one.

**An order's first VAT invoice waits for a return being settled** (issue #2903).
While a return of the order has a settlement started and not finished, what it
refunded is not certain, so `409 INVOICE_RETURN_UNFINISHED` refuses the invoice and
names the return to finish first (`details.reference`, `details.returnCaseId`). A
proforma is not refused. An automatic invoice is not lost: the order is recorded as
waiting (`invoice_deferred_issues`), the order page says which return it waits for,
and the invoice is issued and e-mailed by itself once the return is finished, whatever
`invoices.auto_issue.trigger_status` says by then. A check every fifteen minutes
(`invoices.deferred.sweep`), the longest waiting first, covers a settlement that was
dropped and an attempt that failed. An invoice refused for another reason keeps
waiting: the order page shows the reason, and the log names it once. Whenever it is
issued, by itself or by an operator, its **sale date is the day it was due**, in the
time zone every day on the invoice is read in, so a wait past the end of a
month does not move the sale into the next; its issue date is the day it is issued. An operator who issues the invoice first ends the wait, and so does an order
that turns out refunded in full. With `returns` off nothing waits.

An **amount withheld on a return** — the operator approved less than the
default refund — is a fee or damages, as the operator declares it on the
return line (see *Returns*). A **fee** is part of the goods'
price, at their VAT rate (owner ruling of 2026-11-07): a fee included in the
sale. On a VAT invoice it simply stays charged, since the return's correction
credits only what was refunded, and the correction's line names it, gross:
*Returned goods (return RMA-… of 2026-12-11; 2.30 PLN gross withheld:
opened packaging): product* on an English invoice, the basis being the
operator's reason (*return-related fee* on a line settled before 0.117.0). What a return's refund was lowered by
because a complaint had already refunded part of the line (the line ceiling) is
the complaint's money, not a fee, and is not named. A proforma charges a
withheld amount on a line of its own, *Retained on return: product*
(`line_kind: retained`), at that line's VAT rate; its net is what makes the
rate's VAT row the kept goods' gross plus that amount, under the same per-rate
method. The withheld amount carries no share of the order discount: the returned
goods take their whole share back. **Damages** are outside VAT: the correction
credits the returned goods in full, as if nothing were withheld, and a debit
note documents the amount (below).

### Debit notes

A debit note (*nota księgowa*) documents damages, or a contractual penalty,
withheld on a return line, since 0.117.0 (issue #2787). It is not a VAT
document: it carries no VAT rate, net or VAT summary, and it is never an
invoice. The `returns` module asks for one when a settlement withholds damages,
through `debitNotePort`, and this module checks it before any money moves and
issues it after the refund and the correction. One note per return case, one
line per order line, each naming the case's RMA number, the product and the
operator's reason; on a refused parcel
*Odszkodowanie za nieodebranie przesyłki — zwrot RMA-…: product*. A note issued
after the customer's data was erased has no reason left, and its line states
*związane ze zwrotem towaru* (`debitNote.reasonGeneric`) instead. The note records the seller and the buyer as
on the order, the order's number, the case, the day it was settled, and the VAT
invoice and corrective invoice of the order when they exist; a note issued
before the first VAT invoice names neither. It states that it was settled by
set-off against the refund.

- **Paid.** The buyer paid the damages and did not get them back, yet they are
  not paid toward the order's VAT documents: a VAT invoice records as paid what
  was received less what was refunded less the damages of the order's returns
  (accountant's ruling of 2026-12-21). So the invoice less its corrections
  is what the buyer paid, less the refunds, less the damages.
- **Refused.** A note with no line, or a line of no amount, is refused with
  `422 DEBIT_NOTE_EMPTY` (`details.returnCaseId`); a seller with no company data
  with the invoice's own refusal. Before settlement either refusal stops the
  settlement, and nothing is issued.
- **Asked again.** Asked again for a case, the module answers the note already
  issued when its amounts are the ones asked for: the same amount on each order
  line and the same total. Other amounts are refused with
  `422 DEBIT_NOTE_AMOUNT_CHANGED` (issue #2903), before settlement as at issue,
  and nothing is issued. The sentence names the issued note's number, total and
  amount on each line; `details` carry them as `debitNoteId`, `number`,
  `currency`, `total`, `lines` and `lineAmounts`, beside `requestedTotal` and
  `requestedLines`. An issued note is never changed. A settlement that
  withholds no damages asks `validateNoNoteForReturn` instead: a case with no
  note answers nothing, and a case whose note is issued is refused with the
  same code, `requestedTotal` `0.00` and no `requestedLines`. A first note with
  no line is still `DEBIT_NOTE_EMPTY`.
- **Read.** **Invoices → Debit notes** lists them, newest first, with the
  case, the order and the amount, and downloads each PDF; the command palette
  opens the list (*Debit notes*). A holder of `invoices:read` sees the notes of
  the orders within their reach, as for invoices. The return case links its
  note, also on the buyer's page, where whoever may see the order downloads it
  (`GET /api/v1/orders/:id/debit-notes/:noteId/pdf`). The note is never in the
  invoice list or among the order's invoices, and no reader of invoices, such
  as `invoiceReadPort`, lists it.
- **No event.** Issuing a note emits nothing: nothing downstream of invoices,
  a ledger or e-invoicing, may take it for an invoice.
- **Languages.** A note is in the languages of the VAT invoice it refers to, and its lines name the
  products as that invoice does. A note issued before the first VAT invoice has the languages that
  invoice would have, and the names the order kept (see *The languages of an invoice*). Both are stored
  on the note (`primaryLanguage`, `secondaryLanguage`, and `secondaryName` on a line). The operator's
  reason is printed as typed in both. A note issued before this, or for an invoice issued before the
  two languages, is in Polish only.
- **PDF.** A fixed layout, drawn on demand; no document template applies. In two languages the labels
  are beside each other, and in the table and under each sentence the second language stands on its own
  line, in smaller type. Its texts in a further language are the keys that begin with `debitNote.` and
  `pdf.` on the *Translations* screen, in English until they are filled in. A note keeps the labels
  it was issued with, as an invoice does.

A **complaint refunded before the order was invoiced** is a price reduction
granted after delivery. The VAT invoice charges the goods at full value, and
the complaint's corrective invoice is issued straight after it, as for a
complaint settled after the invoice (*Corrective invoices*, below): it
references the invoice, carries the invoice's sale date and reduces the goods at
their VAT rate. It counts every complaint settled with a refund or a credit,
whether or not the money has been paid out yet; a complaint not settled yet,
rejected, cancelled, replaced or repaired changes nothing. The invoice does not
deduct such a complaint's refund from what was paid: the correction accounts for
it. On a gateway order that holds whatever state the refund is in, and only up to
what the gateway recorded beyond the order's other refunds: a refund the
gateway has not reported yet, or one paid out later by hand through it, is never
deducted twice nor shown as an overpayment. A complaint settled before 0.116.0,
whose case says no corrective invoice was due, counts the same way. For example, of 3 × 10.00 and 1 × 20.00 net at 23 % (61.50 paid) a complaint
refunds 12.30 on the first line: the invoice is 61.50, paid 61.50, and the
correction issued straight after it credits 10.00 net and 2.30 VAT.

Issuing the invoice answers what became of those corrections: `corrections` in
the response lists each one `issued` (its case, invoice id and number) and each
one `failed` (its case and the refusal's error code). A correction that cannot be
issued leaves the invoice issued, and so does any other error after the invoice
is saved: the issue still answers `201` and still sends the invoice's e-mail,
with one `failed` entry whose case is `null` when the error belongs to no one
case — `MODULE_DISABLED` when `returns` was switched off in between. The complaint's refund then records the
corrective invoice as failed, and an operator with `returns:write` issues it from
the case once the cause is fixed (*Issue corrective invoice*). Until the invoice
exists, the case says that its correction is waiting for it.

A **proforma** issued after such a complaint shows it as a price reduction on a
line of its own, *Obniżka ceny (reklamacja): product*
(`line_kind: price_reduction`). The line has quantity 0, the product's VAT rate
and unit, and a negative value: the complaint money, its net worked out so that
the rate's VAT row is the kept goods' gross less that money, under the same
per-rate method. Its unit price is that net spread over the units kept, for
information only. It carries no share of the order discount. Per order line,
what a return withheld and what a complaint refunded are netted into one line:
*Retained on return* when more was withheld, the price reduction when more was
refunded, and no line when they cancel. A refund still waiting for a person is
taken off the proforma before it is deducted from what was paid, so until it is
paid the proforma shows it as an overpayment.

### Corrective invoices

A return or a complaint settled with a refund or a credit **after** the order
was invoiced gets a corrective invoice (`kind: correction`), one per case. It
credits gross amounts, at the VAT rate of the invoice line it corrects, and never
more than is left of the invoice. A replacement or a repair moves no money and
issues no correction.

Since 0.117.0 (issue #2819) that correction is **mandatory** after a VAT invoice
this module issued (`origin: platform`): the *Returns* settlement cannot switch
it off, and refuses `createCorrectiveInvoice: false` with
`422 VALIDATION_FAILED`, `details.code` `corrective_invoice_required` (art.
106j(1) of the Polish VAT Act: an issued invoice whose taxable amount goes down
is corrected). An ERP-imported invoice (`origin: erp_import`) is corrected where
it was issued, so the operator's choice stays there. A VAT invoice this module
issued is never edited or cancelled in place: no route or Command changes its
lines, its amounts or its number once it is `ready`, and a correction is the
only way its value changes. `invoiceReadPort` records carry `origin`, so a module that reads
them can tell the two apart.

**A return** credits the goods that came back. Its line names the return and
the day it was settled in the sales channel's time zone, or in `returns.time_zone` when one is named there, never the
day the goods were received: *Zwrot towaru (zwrot RMA-… z dnia 2026-12-11):
product*, and, when something was withheld, the fee and its basis, gross (see
above). When a line came back in full before the first invoice after a
complaint on it, the return case that completes the line issues one correction
crediting its refund and the complaint money together, named *Zwrot towaru po
reklamacji (reklamacja RMA-… uzgodniona 2026-12-03; zwrot RMA-… z dnia
2026-12-11): product*; that complaint gets no correction of its own for the
line. A **parcel refused and never delivered**, settled after the invoice,
zeroes its goods the same way, and its line names the refusal, never a receipt
of the goods: *Delivery refused (return RMA-… of 2026-12-12): product* on an
English invoice, and its Polish equivalent, which states a refusal to accept
the parcel, on a Polish one (`lines.deliveryRefused`), the date again the day
the case was settled in that time zone. On an invoice issued under the
per-rate VAT method, the correction is worked out from what the invoice keeps:

- When the case refunds its default amount, the invoice keeps, at each rate,
  exactly the VAT on the sum of the nets of the kept quantities: the same
  figures an invoice issued after the return would show. For example, returning
  one unit of 3 × 10.01 net at 23 % (36.94 gross) refunds 12.32, and the
  correction credits 10.01 net and 2.31 VAT, which leaves 20.02 net and 4.60 VAT.
- When the operator approved a lower amount, the invoice keeps the rest of the
  gross at that rate, split into net and VAT by the same rule. For a few amounts
  no net gives that gross exactly (6.00 of 12.32 at 23 %, for example). The
  correction itself then follows the rule, and what the invoice keeps may differ
  from it by 0.01 at that rate until the next correction. The money is always
  exact.
- On an order whose discount carries no VAT, the returned goods' whole share of
  the order discount is credited back on a 0 % line, whatever amount was approved, and the goods are credited at the
  approved amount plus that share. What was withheld stays on the invoice at the
  goods' VAT rate, as an invoice issued after the return shows it. For example,
  on 3 × 10.01 at 23 % less a 6.94 discount, approving 5.00 for one unit credits
  5.94 net and 1.37 VAT at 23 % and −2.31 at 0 %, a total of 5.00, and leaves
  24.09 net and 5.54 VAT at 23 % and −4.63 at 0 %. Corrections issued before
  0.116.0 credited a share in proportion to the amount approved and are not
  changed.
- The delivery and the payment surcharge are credited only on a consumer's
  withdrawal: the return that completes the withdrawal from a B2C order. Each is
  credited on a line of its own (`lineKind` `delivery` or `payment_surcharge`),
  named like the invoice's line and at its VAT rate, for the amount the
  settlement refunded. A charge the invoice lists at several rates is credited at
  each, in proportion to what the invoice still charges there. After a full withdrawal the invoice nets to zero. A
  correction that would credit more of a charge than the invoice still charges
  for it is refused with `422 INVOICE_CORRECTION_EXCEEDS_CHARGE_REMAINING`
  (`details.code` is the charge, `delivery` or `payment_surcharge`, with
  `remaining` and `currency`), before any money moves.
  Business customers' returns never credit them.

**A complaint** settled with money is a **price reduction**: the buyer keeps the
goods, so their price is reduced and no quantity comes back. The correction's
line is named
*Uznana reklamacja (RMA-… uzgodniona 2026-12-10) – obniżka ceny: product*
on a Polish invoice and
*Accepted complaint (RMA-… agreed 2026-12-10) – price reduction: product*
on an English one, with the day the complaint was settled, and has quantity 0. The correction is
recorded in the VAT period in which it is issued; the date the complaint was
accepted is printed in its reason. Its net value is the reduction, and its unit
price is the reduction spread over the units still on the invoice. It credits no
discount, because the discount stays with the kept goods, and it does not lower
the quantity a later return of the same line is credited from. For an
integration that reads invoice lines: on a correction or a proforma, a line with
quantity 0 and a non-zero net value is a price reduction, and its value is its
net and gross values. A VAT invoice never carries one.

**The reason and the cause.** A correction issued from 0.117.0 on states, once for
the whole document, why it corrects and what caused it:

- `correctionReason` — the reason of its lines without the product, from the same
  wording and in the invoice's primary language (`secondaryCorrectionReason` in the second one):
  *Zwrot towaru (zwrot RMA-… z dnia 2026-12-11)* for a return,
  *Uznana reklamacja (RMA-… uzgodniona 2026-12-10) – obniżka ceny* for a complaint. Lines that state different reasons (a fee withheld on
  one of them, say) give each reason once, joined with `; `. The text is at most 256
  characters, the length a structured e-invoice carries a correction's reason in. A
  longer one first lists fewer of the complaints a returned line folds in, ending the
  list with `…`, and always keeps the return and its day. Still too long, it keeps as
  many whole reasons as fit and ends with `; …`, so a reason is never cut in the
  middle. A correction that credits only the delivery or the surcharge states its
  return. A caller that sends no return day gets the same wording without the day,
  such as *Zwrot towaru (zwrot RMA-…)*, so every correction issued from 0.117.0 on
  has a reason. A fee is stated in the generic wording, *…; 2.00 PLN gross
  withheld: return-related fee)* on an English invoice, even when the line names it with the
  reason the operator typed: that free text stays on the line, never in the
  reason or the event. Damages withheld on a return name nothing here, since the
  correction credits the goods in full: the reason is the return's, or the
  refusal's, and the cause `return` or `refused_parcel`.
- `correctionCause` — `return`, `complaint`, `refused_parcel`, or `mixed` when more than
  one applies, such as a line returned in full after the complaints it folds in. More
  values may be added later. A consumer that meets a value it does not know treats the
  correction as `mixed` and reads its reason.

The PDF prints the reason right under the title, as *Przyczyna korekty: …* on a
Polish invoice (`pdf.label.correctionReason`). Both fields are on the admin invoice
detail, on the `invoiceReadPort` record, and on the `invoice.corrected.v1` payload,
for an e-invoicing producer to read. A correction issued before 0.117.0, and every
other kind of invoice, has `null` in both, and nothing is filled in afterwards.

A correction that would credit more goods at one VAT rate than the invoice still
charges at that rate is refused with
`422 INVOICE_CORRECTION_EXCEEDS_RATE_REMAINING` (`details`: `taxRate`,
`vatRatePercent`, `remaining`, `currency`), before any money moves.

The other refusals of issuance and correction (issue #633; each was
`VALIDATION_FAILED` before):

| Refusal | Code | `details` |
| --- | --- | --- |
| The seller's VAT number and company data are not configured | `422 INVOICE_SELLER_DATA_MISSING` | `setting` |
| A correction in another currency than the corrected invoice's | `422 INVOICE_CORRECTION_CURRENCY_MISMATCH` | `requestedCurrency`, `invoiceCurrency`, `originalInvoiceId` |
| A correction total above what its lines and charges credit, or (`details.code: below_charges`) below the charges alone | `400 INVOICE_CORRECTION_TOTAL_EXCEEDS_LINES` | `total`, `linesTotal`, `currency` |
| A correction with no line and no charge, which would credit nothing (issue #2787); no number is drawn, whoever asks | `422 INVOICE_CORRECTION_EMPTY` | `originalInvoiceId` |

The **amount due** is the gross less what was paid, and never negative. When
more was paid than the gross, the amount due is 0 and the invoice states the
difference as the **overpayment** (`overpayment` in the API, the
*Overpayment* row on the admin screen, *Nadpłata* on the PDF — the label is a
setting of the totals block, and the row can be hidden there).

A correction that lowers the amount asks for no payment (issue #3282): its amount
due is 0, and `reductionAmount` states by how much it lowers the amount, gross.
Every correction the platform issues is one; an imported correction is one when its
total is negative, and with a positive total it raises the amount and keeps its
amount due. `correctedInvoice` names the corrected invoice: its number, issue date
and, once recorded, its KSeF number. The admin screen links it and shows the
reduction in place of *Paid* and *Amount due*. The stored amounts keep their
values and signs.

When the accounting system reports a document as paid, the platform records its
gross as paid (`paidTotal`). A correction that lowers the amount is not recorded as
paid (issue #3306): it is money to give back, and the refund is recorded on the
payment and the return. The message stays visible as an entry on the document in
the audit log, `invoice.vendor_paid_not_applied`. An imported correction that raises
the amount is recorded as paid, like an invoice.

The PDF of such a correction prints, in the document's language, *Dotyczy faktury:
… z dnia …* under the title, *Numer KSeF faktury korygowanej* once that number is
recorded, and *Kwota zmniejszenia (na korzyść nabywcy)* in place of the paid,
amount due, overpayment and total rows. The totals block's switches and labels for
those rows do not apply to it. The wording says nothing of whether the money was
already returned, so the document reads the same on every day. A correction issued
before this wording keeps the print it was issued with (`correctionWording: null`).

## Orders paid by a related payer {#orders-paid-by-a-related-payer}

An order placed with a related payer (the *Related payers* module) carries the payer's billing
snapshot, so its invoice is issued to the payer. The invoice ledger records it under the payer —
`payerOrganizationId ?? organizationId` — and the admin invoice list's reach and its
*Billed organization* filter use the same expression, so such an invoice is listed under the payer and not
under the buyer. The payer downloads it through its read-only view of the order.

## Entities

`Invoice` (number, `kind ∈ {invoice, proforma, correction, wz}`,
`status ∈ {pending, ready, cancelled}`, `origin ∈ {platform, erp_import}`,
issued/sale/due dates, currency and totals; immutable once `ready`, changed only
by a correction).

An `Invoice` also stores the languages it was issued in (`primaryLanguage`, `secondaryLanguage`) and
its payment method and correction reason in the second one; an `InvoiceLine` stores the name and the
unit in it. Migration `20261226T120551_invoices_two_languages.ts` adds these columns, `null` for every
existing row; rolling it back drops them.

`DebitNote` and `DebitNoteLine` (a debit note and its lines, immutable once
issued; see *Debit notes*).

`InvoiceDeferredIssue` (`invoice_deferred_issues`: an order whose automatic VAT
invoice waits for a return or was then refused, with the reason and the day it was
due; deleted with the issue of the invoice). Rolling back the migration that added
it drops the waiting invoices: issue those by hand.

`InvoiceLine` (an immutable snapshot of one line at issuance). Its `lineKind`
says what the line is: `goods`, `delivery`, `payment_surcharge`, `discount`,
`retained` (an amount withheld on a return) on an invoice or a proforma, or
`price_reduction` (a complaint refunded before the proforma) on a proforma. Every line of a
document, a correction included, records it; it changes no amount. A line issued
before kinds were recorded carries `null` and is told apart as before, by
whether it names an order line, by its quantity and by its sign. A delivery or a
payment surcharge has one line per VAT rate it was charged at, so a document may
carry several lines of one of these kinds.

The invoice detail (`InvoiceDetail` in `@endora-commerce/contracts`, returned by
`GET /api/v1/admin/invoices/:id` and handed to the PDF render) publishes both
stored fields on every line of an invoice, a proforma and a correction:
`orderItemId` (the order line the invoice line was issued from, or `null`) and
`lineKind` (the kind above, or `null`). A price reduction names, through
`orderItemId`, the goods line it reduces: the goods line with the same
`orderItemId` on the same proforma or, for a correction, on the original. A
consumer of the detail, such as an e-invoice serializer or an ERP export,
matches the two on `orderItemId` rather than on the line's name, which a
translation override can change. Both fields are optional in the schema, so a
producer outside this module may leave them out.

## Numbering

Two facts about an invoice number pull in opposite directions, and both are
deliberate:

- the **sequence** is drawn per `(sales channel, kind, year)`, gap-free, under a
  row lock — `invoice_number_counters`;
- the **number** is unique across the whole platform — `invoices_number_unique`.

What turns the first into the second is a pattern, held in a Setting per
document kind and scopable per sales channel:

| Kind | Setting | Default |
| --- | --- | --- |
| VAT invoice | `invoices.numbering.invoice.pattern` | `FV {seq}/{channel}/{YYYY}` |
| Proforma | `invoices.numbering.proforma.pattern` | `PRO {seq}/{channel}/{YYYY}` |
| Correction | `invoices.numbering.correction.pattern` | `KOR {seq}/{channel}/{YYYY}` |
| Debit note | `invoices.numbering.debit_note.pattern` | `NK {seq}/{channel}/{YYYY}` |

The system-default channel's debit notes start as `NK {seq}/{YYYY}`, as its
invoices keep their historical shape.

### Tokens

| Token | Renders |
| --- | --- |
| `{seq}` | the drawn sequence number |
| `{seq:N}` | the same, zero-padded to width `N` |
| `{channel}` | the sales channel's `code`, uppercased |
| `{YYYY}` / `{YY}` | the year of the issue date, 4 or 2 digits |
| `{MM}` | the month of the issue date |

Everything else is literal text. The channel `code` is immutable and unique, so
a number already rendered through `{channel}` can never be invalidated by a
rename; keep a separator on both sides of it, because `FV {channel}{seq}` loses
the boundary between two variable-length fields and renders `FV A12` for both
(`a1`, 2) and (`a`, 12).

### Three refusals, and which one is the guarantee

Because the sequence is per channel and the number is not, two channels whose
patterns can render one string are a duplicate waiting to happen. Three layers
stand between that and a customer's document:

1. **The shipped default carries `{channel}`**, so creating a sales channel
   does not arm a collision. The system-default channel is pinned once, at boot,
   to the historical `FV {seq}/{YYYY}` — an existing deployment's series does not
   change shape — and only while nobody has configured the setting.
2. **`400 INVOICE_NUMBER_PATTERN_COLLIDES`** on the settings write, naming the
   channel the pattern collides with. It refuses a *possible* collision: at a
   configuration write nothing is at stake, so a conservative refusal costs one
   edit.
3. **`409 INVOICE_NUMBER_ALREADY_ISSUED`** at issuance, naming the channel that
   already holds the number. This is the guarantee — it is the one chokepoint
   every number passes through — and it refuses only an *actual* duplicate. The
   transaction rolls back, so the counter draw is undone and no gap is left.

A deployment that is already configured into a collision is reported at boot,
once per colliding pair, and is **not** blocked: a fixable invoicing
misconfiguration must not become a storefront outage.

## Before you uninstall it {#before-you-uninstall}

Finish every started settlement of a return first (see *A settlement
started and not finished* in *Returns*). A normal `module:uninstall` keeps which corrective invoice belongs to which return: install the module
again and finish the settlement then. Never uninstall it with `--hard` while a
settlement is started: the record of what was issued for a return is deleted and cannot be restored.

## In the audit log

Issuing an invoice and issuing a correction are each one entry in the
platform-wide audit log (`invoice.issued`, `invoice.corrected`). That log is read
by everybody holding `audit_log:read` whatever Organizations they may see, so an
entry names the document and holds no amount: its number, kind, order, sales
channel and — for a correction — the original invoice, how many lines reduced a
price and which kinds of charges were credited (`chargeKinds`). The totals are on
the invoice itself. Entries recorded before this change keep the amounts they
were written with.

Each document is issued as a Command, so its entry is written in the same
transaction as the document, its lines and its number: an issued document always
has its entry, and a refused issuance leaves neither. The entry names the operator
in scope: the one who issued the invoice, the one who settled the return a
correction belongs to, or the one whose order status change triggered automatic
issuance. Issuance with no operator in scope, such as a status change made by a
background job, records the entry with no operator.

An automatic invoice that starts to wait for a return is `invoice.auto_issue_deferred`,
with the order and the return by id, or the code of what refuses it once no return is
in the way; a wait that ends with no invoice is
`invoice.auto_issue_withdrawn`, with the code of the reason.

Issuing a debit note is one entry, `debit_note.issued`, naming the note's
number, order, return case and sales channel and how many lines it has, never an
amount or a reason.

## Extension points

- **Numbering scheme** — `services/invoice-number-generator.ts` renders the
  pattern (`formatInvoiceNumber`) and draws the sequence;
  `services/invoice-number-collisions.ts` decides whether two channels can
  render one string. Add a token in the first and the probe grid in the second
  will compare it.
- **e-invoicing** — for KSeF / Peppol / similar, plug a sender adapter
  that consumes `invoice.issued.v1` events.

## PDF templates

Invoice PDF layouts are designed in **Document templates → Invoice** (the
**Templates** tab of **Invoices** opens it; the former `/invoices/templates`
addresses redirect there). The invoice blocks — header, parties, line items,
VAT summary, totals, notes, spacer, divider, logo, footer — plus blocks other
installed modules contribute to invoices (a KSeF section) are the invoice
template's palette. Every invoice PDF — the administrator and customer
downloads, the regenerate, and the PDF attached to the invoice e-mail — is
produced from the default invoice template of the invoice's sales channel,
else the default for all channels, else the built-in invoice layout. Invoice
PDFs are printed in the languages of the invoice (see *The languages of an invoice*).

On an invoice in two languages every label is printed in both, `Data wystawienia / Issue date`.
In the tables the second language stands on its own line under the first, in smaller type: the
column headers, the items' names and the units. A text that is the same in both is printed once. The
amount in words and the format of the numbers are the primary language's. The amount in words is
written in Polish when the primary language is Polish and in English for any other, and the
Translations screen does not change it: a number is spelled by the grammar of the language, not taken
from a phrase, so each language needs rules of its own in the platform. A label typed in the template is printed as typed. The notes and the
footer block have a *Text in the second language*, printed under their text on an invoice in two
languages only; a typed footer without one is printed alone. The default footer says its sentence in
both languages and the seller's line once.

The labels of the second language are this module's translations. English and Polish are delivered;
for another language the shop adds them under **Settings → Translations** (`/settings/translations`),
module `invoices`, the keys that begin with `pdf.` and `lines.`. **Until then its labels are
printed in English**: a shop that sells in German issues invoices with Polish and English labels
beside German item names.

**An issued document keeps its labels.** They are stored with it in both languages, with the shop's
own wording, when it is issued. A label translated or changed later, or a language switched off,
changes the documents issued from then on and no reprint of an earlier one. A document issued before
labels were stored prints those of today.

The logo block prints an image picked from the assets library. A PDF loads
nothing from a web address: a template that names its logo by URL is refused
when it is saved, and one stored before that prints without a logo until the
image is picked from the library.

A notes or footer block can print a correction's own values, with
`{{var invoice.correctedNumber}}`, `{{var invoice.correctedIssuedAt}}`,
`{{var invoice.correctedKsefNumber}}` and `{{var invoice.reduction}}`. They are empty
on every other document and on a correction that keeps the earlier print.

The document's own KSeF number is printed exactly once: by a placed block that prints it, or
otherwise by the header.

The former invoice-template administration API (`/api/v1/admin/invoice-templates*`)
is withdrawn; invoice templates are managed through
`/api/v1/admin/document-templates`. Invoicing cannot be switched on without
Document templates, and Document templates cannot be switched off while
invoicing is on.

## When organizations are merged {#when-organizations-are-merged}

The duplicate's invoices move to the organization that stays. The issued document, with the
buyer's name, tax ID and address as printed, does not change. See *Merging duplicate
organizations* in the Organizations documentation.
