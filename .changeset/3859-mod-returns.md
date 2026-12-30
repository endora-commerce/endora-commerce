---
'@endora-commerce/mod-returns': minor
---

The settlement form of a return shows what the settlement comes to before you settle (issue #3859).

- Above *Settle case*: the goods, the delivery and the surcharge given back, what is withheld, what lowers a debt or the amount to pay, and what is paid out, by the payment gateway or by hand. The server works it out by the settlement's own rules; before, the page did so itself, and only for an order owed on a credit limit.
- What is still missing is listed below the sum. No earlier sum stays while a new one is on its way or the form is refused, and nothing is settled then.
- The page sends the payout it showed with every refund that pays out money or lowers a debt, so a settlement whose figure has changed is refused with `RETURN_PAYOUT_MISMATCH`.
- New: `POST /api/v1/admin/returns/:id/settlement/preview`, under `returns:write`.
