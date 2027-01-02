---
title: "Consumer withdrawals: a guide for the shop"
description: What the shop's staff do when a consumer withdraws from a contract, what the platform does by itself, and how to put the instruction and the model form in the order confirmation.
sidebar_label: Consumer withdrawals (guide)
---

# Consumer withdrawals: a guide for the shop

A consumer who buys online may withdraw from the contract within 14 days of receiving the goods, without giving a
reason. This page says what the platform does by itself and what stays with the shop. The technical description is
in [Returns](./returns.md#consumer-withdrawal).

## What the platform does {#what-the-platform-does}

- **It takes the withdrawal.** A private person signed in to the account that placed the order can withdraw from the
  whole order or from chosen products, also before delivery. The button *Withdraw from contract here* is on the page
  of the order and in the order confirmation e-mail. A link in the footer of the shop leads to the choice of the
  order.
- **It confirms it at once.** The customer gets an e-mail with their statement and its date and time. When the e-mail
  cannot be sent, the platform tries again every hour during the first day, then once a day, until it is sent.
- **It asks for an account number where one is needed.** When the money cannot go back the way it was paid, the form
  asks for a bank account number and for consent to a bank transfer. For an order paid by bank transfer it asks only
  for the number. Both are optional and never stop the withdrawal.
- **It counts the refund deadline.** The case shows by when the consumer has to be refunded. Administrators who may
  view returns get a notification three days before the date and another when it has passed. They get none while the
  shop may still wait for the goods. **Refunds due to consumers** in the command palette (⌘K or Ctrl+K) opens the
  list of what is due.
- **It lets the customer change their mind.** The page of the case offers **Cancel the withdrawal** while the case can
  still be cancelled. It asks first, and says that the withdrawal then no longer counts and that a new one is possible
  only within the withdrawal period. A customer who cancels the withdrawal gets an e-mail that the contract stands, and
  may withdraw again while the period runs.

## The order button {#order-button}

Consumer law asks for a button that names the duty to pay. Every button that places an order therefore reads
**Order with obligation to pay** for a private person: the one at checkout and the one-click one on the product page.
A company keeps *Place order* and *Buy in one click*. When the shop cannot tell who is buying, it shows the wording
for a private person.

The one-click button places the order at once. A private person reads that under it: the saved address, delivery and
payment method are used, and the delivery cost is added.

A button that only leads to the checkout, such as *Place order from this quote*, keeps its text.

To change the wording, edit `commerce.order.withDutyToPay` under **Settings → Translations**. Keep the duty to pay in
your text. Texts you set for *Place order* and *Buy in one click* apply to companies only.

## What the shop does {#what-the-shop-does}

### Mark which products can be returned {#returnable-products}

**A product is not returnable until you say so, and a consumer can withdraw only from returnable products.** When an
order has none, neither the order page nor the confirmation e-mail offers the withdrawal. Before you open the shop to
consumers:

1. In the product list, select the products and choose **Bulk edit → Returnable → Yes — returnable**.
2. Leave out only the products from which the law allows no withdrawal, for example goods made to the customer's order.

An order keeps the setting its products had when it was placed. A later change does not reach it.

While private customers can order and no product is marked, the empty list of returns warns you about it.

### Check a withdrawal sent after the 14 days {#late-withdrawal}

The platform does not know the day of delivery. It counts the 14 days from the day you completed the order, and
accepts withdrawals for 7 more days, because the parcel may have arrived later. If your shop's own return period is
longer than 14 days, the 7 days follow that period.

The customer is told that the date counts from the day you completed the order, and that they may contact you when the
goods came later.

When a withdrawal comes after the 14 days, the **Consumer withdrawal** panel of the open case says when they ended:

- **Before you refuse it**, look up in the parcel's tracking when the customer received the goods. The 14 days run
  from that day.
- **When the last day was a public holiday**, accept a withdrawal sent on the next working day. The platform moves a last
  day on a Saturday or Sunday to the Monday, but it does not know public holidays.
- **When your shop's own return period was still running**, the panel says that instead.

The panel says this only of a withdrawal the customer sent from their own account. For a return filed another way,
compare the dates yourself.

To keep the dates close to the truth, complete an order when the goods have been delivered, not when they are sent. Take
care in two cases:

- **A delivery method that completes the order at dispatch.** When its **Order status on shipment success** is
  *Completed*, the date shown to the customer is too early by the time of the delivery. Choose *Shipment Sent* there
  and complete the order after the delivery.
- **An order delivered in parts.** The 14 days run from the day the customer received the last part. Complete the order
  only then.

A return filed by a colleague of the customer, or by your staff in a support session, is treated as a withdrawal when the
consumer could withdraw on that day. It has the same refund deadline.

### Withdrawals and complaints {#complaints}

A complaint does not take away the right to withdraw while the 14 days run:

| What became of the complaint | Withdrawal in the shop | Refund for the unit |
| --- | --- | --- |
| Rejected or cancelled | Yes | What was paid |
| Settled by a replacement or a repair | Yes | What was paid |
| Settled by a price reduction, in money or as store credit | Yes | What was paid, less the reduction |
| Settled with the whole price | No, the money was given back | None. Delivery and the surcharge still go back when the rest of the order is withdrawn |
| Not settled yet | No. The form names the product and asks the customer to contact you | You decide with the complaint |

- A replacement or a repair does not start the 14 days again.
- The customer's page of the case says why such a product gives back less: what was paid, the reduction and the number of the complaint.
- A reduction for several units is shared evenly. Of the units of one product, those without a reduction count first.
- The settlement form proposes the amount. You can change it up to the amount shown there.
- When a customer wrote to you in time while the complaint was open, the date of that statement counts. File the return
  when the complaint is settled, and [mark it as a consumer withdrawal](#withdrawal-mark) with the day you received the
  statement.

**A full refund of a complaint gives back no delivery cost and no surcharge.** When the customer has withdrawn from the
rest of the order and the complaint is about the last products, the settlement form tells you so. To give these back
too, before you settle the complaint:

1. Explain to the customer what you are about to do. The page of the complaint will say *Cancelled*, and they get an
   e-mail about it only when that status is set to notify them.
2. Cancel the complaint. Do not reject it: a rejection tells the customer that you refused their complaint. A complaint
   that is already *Received* can be cancelled only when **Returns → Workflow** allows the step from *Received* to
   *Cancelled*, which the standard workflow does not. Add the step there first. Every administrator who may settle returns may also
   change the workflow.
3. File the same units as a return, [mark it as a consumer withdrawal](#withdrawal-mark) and settle it.

Once the complaint is settled, the platform can no longer give these amounts back. Pay them outside the platform and
issue the corrective invoice by hand.

### Mark a withdrawal that came by e-mail or letter {#withdrawal-mark}

The form is not offered to company accounts, so a statement about a company's order reaches you by e-mail or letter.
Whether the customer has a consumer's right to withdraw is yours to judge. When you treat the statement as a consumer's
withdrawal:

1. Open the return. If there is none yet, it has to be filed first.
2. In the card **Case**, choose **Mark as a consumer withdrawal**.
3. Enter the day you received the statement, and the reason: why, and where the statement is kept.

The case then has the refund deadline, counted from that day, and the notifications before it ends. Another resolution
than a refund needs the consumer's consent. The customer gets no e-mail about the mark.

You can change the day or the reason, or undo the mark, until the case is settled or money has moved for it. Undoing it
also deletes the consents and the account number recorded for the refund.

### When the confirmation did not go out {#acknowledgement-not-sent}

The case of a withdrawal has a card *Confirmation of the withdrawal*. It says when the e-mail was sent, or why it has not
been. After five failed tries, administrators who may view returns get a notification, once.

- **Send the confirmation again** on the card tries it at once, for example after the e-mail settings were repaired.
  You need the permission to edit returns.
- **Show the text to send yourself** gives the confirmation in Polish to a customer who writes in Polish and
  in English to any other. It is the platform's own wording of this legal notice, so neither the Translations screen nor
  the e-mail you edited changes it. When it cannot go out — the address is wrong or
  was erased — copy or print it and send it to the customer yourself. The law asks that the consumer gets it.

### Refund in time {#refund-in-time}

- Refund the customer within 14 days of receiving the withdrawal. You may wait until the goods arrive, or the proof
  that they were sent back.
- Mark the goods as received, or record the tracking number of the parcel sent back: **Record inbound shipment** under
  the case's shipments asks for it. You can leave it empty, and the dialog then reminds you that the case goes on
  waiting for the goods. Until then the case waits for the goods, and nobody is notified.
- The refund goes back the way the order was paid. A credit limit is offered as the refund method only when the order
  was paid by one; otherwise the settlement refuses it, also when the customer agreed to another method.
- When you send a refund yourself, for example by bank transfer, choose **Mark as paid out** on the case afterwards.
  Until then the refund counts as not made.
- When a withdrawal reached you by e-mail before it was filed, choose **Set an earlier date received** on the case.
  The deadline is then counted from that day.

- While no payment is recorded for the order, there is nothing to refund: the case has no deadline and nobody is
  notified. When money arrives, the deadline is back, still counted from the day of the withdrawal.

### Settle a withdrawal whose goods never left {#never-sent}

1. Authorize the case.
2. Settle the refund. The settlement is offered as soon as the case is authorized: there is nothing to receive, so the
   case never shows *Received*.
3. Cancel the order. That releases the units held for it, and gives no money back a second time.

A return never changes stock. Units that never left are released when the order is cancelled; goods that came back are
added to the stock by you, or by your ERP system.

If goods do arrive after all, choose **Goods are coming back** on the case first. Then add the parcel under the case's
shipments and mark it as received. Before the settlement, the case then waits for the goods and is settled once they
are received. After the settlement, the goods are recorded and the case stays settled.

### Inform the customers {#inform-customers}

- Describe the withdrawal function in your shop's terms. State the statutory period only. The 7 extra days are there
  because the platform does not know the day of delivery, and are no promise to the customer.
- Keep giving customers the statutory instruction on withdrawal and the model withdrawal form, also in the order
  confirmation. The function in the shop does not replace them.
- Tell the customers where to send the goods back and who pays for it. Set **Return address** and **Who pays for
  sending the goods back** in **Settings → Returns**, for the whole shop or for a sales channel. The confirmation of
  the withdrawal, the e-mail about an authorised return and the page of the case then say both, and the withdrawal
  form says who pays. For a consumer's withdrawal this setting decides, also inside the free-return window. A case
  keeps what it said when it was filed. While nothing is set, nothing is said: say it in your own terms. See [Where
  the goods go back, and who pays](./returns.md#return-shipping), with what to do after an upgrade to 0.118.0.

## The instruction and the model form in the order confirmation {#order-confirmation}

You can add both to the e-mail yourself. You need the permission to edit transactional e-mails.

1. Open **Messaging → Transactional emails** and choose **Order confirmation**.
2. Choose the **Language**.
3. Add a **Rich text** block above the footer and paste the text of the instruction and of the model form.
4. Put `{{if order.withdrawalUrl}}` before the first word and `{{/if}}` after the last one. The text then appears only
   in the confirmation of a consumer's order. Without them, companies get it too.
5. Keep the button *Withdraw from contract here*.
6. Choose **Preview email**, check the text, and save.
7. **Repeat this for every language your shop uses.** A sales channel with its own version of the e-mail needs the
   block there as well.

Good to know:

- **Paste the text rather than only a link.** A linked page can change after the order, while the e-mail stays with
  the customer as it was. You can add a link beside the text.
- A file cannot be attached to this e-mail.
- **Your saved version stays as you saved it.** Later changes to the e-mail that comes with the platform do not reach
  it. If your shop already had its own version before the withdrawal function came, it has no button: add a button
  block with the label *Withdraw from contract here* and `{{var order.withdrawalUrl}}` as its address. The block is
  left out of a company's e-mail.

## The law in brief {#law}

The withdrawal function is required by art. 11a of Directive 2011/83/EU, added by Directive (EU) 2023/2673. It
applies in the European Union from 19 June 2026. Poland is still preparing its act, so the requirements may change.

This page describes the product and is not legal advice.
