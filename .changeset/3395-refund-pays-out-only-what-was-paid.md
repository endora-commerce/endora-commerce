---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-credit-limits': minor
'@endora-commerce/mod-returns': minor
---

**Breaking.** A refund of an order bought on a credit limit and not marked as paid first lowers what is owed for the order, whichever payment method it is made by (issue #3395). Before, a refund by bank transfer paid out money the shop had never received, and the order stayed owed.

- Only what the return is worth above the debt is paid out. The settlement form shows both amounts and asks for no payment method when nothing is paid out.
- A settlement request may state the `payoutAmount` it expects. Another amount than the one to be paid out is refused with the new `422 RETURN_PAYOUT_MISMATCH`, before anything moves. `refundPaymentMethodId` is needed only when something is paid out.
- The settlement read carries `creditDebt` (what is still owed), and a settled case `creditDebt` (what it lowered, and the rest), which the buyer's page shows as well.
- When the order is paid for between the decision and the money, nothing is lowered or paid out: the settlement is refused with `RETURN_PAYOUT_MISMATCH` and the new amounts, and the operator decides again. `lowerDebtFromReturn` takes the `expectedRemainder` for this and answers `unexpected`.
- `return.refund.settled.v1` carries the new optional `paidOutAmount`: the part of a refund that is paid out. `amount` stays the whole refund, so an accounting integration that books money going out has to read `paidOutAmount`.
- A settled credit whose rest raised no limit, because the organization has none, says `creditDebt.restOutstanding`, and the buyer's page says that the shop settles it.
- For a deployment that replaces `paymentRefundPort`: when it definitely declines the rest, the debt is owed again and the case can be settled another way. The platform's own port asks a gateway only for orders paid through one.
- `CreditTopupPort` gains `restoreDebtFromReturn` and `CreditTopupReadPort` gains `owedForOrder`; a deployment that replaces the ports implements them.
- Returns settled before the upgrade are not changed.
