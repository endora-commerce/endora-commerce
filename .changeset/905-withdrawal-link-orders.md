---
'@endora-commerce/mod-orders': minor
---

The confirmation e-mail of a consumer's order has a button that opens the form to withdraw from the contract for that order (#905). Its address is the new variable `order.withdrawalUrl`, empty for a company's order.

**A shop that changed the text of the order confirmation adds the button itself:** a *Button* block labelled *Withdraw from contract here* (*Odstąp od umowy tutaj*) with the address `{{var order.withdrawalUrl}}`. The button is left out while the variable is empty.

An order records whether a personal account placed it and whether a tax ID was given. Nothing is filled in for older orders.
