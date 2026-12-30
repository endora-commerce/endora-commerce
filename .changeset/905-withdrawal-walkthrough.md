---
'@endora-commerce/mod-returns': patch
'@endora-commerce/mod-invoices': patch
---

Corrections to the consumer's withdrawal, found by walking it as a buyer and as the shop (issue #905).

- The order confirmation offers *Withdraw from contract here* only when the order has a product that can be returned.
- The acknowledgement of a withdrawal no longer says that the page of the case tells how to send the goods back. It does not. A template you saved yourself keeps its text.
- `notIncludedItems` is listed among the variables of that e-mail.
- Returns in the notification bell are hidden while the returns module is off. Entries written before this version stay.
- *Refund due* is shown on a phone too, in the list of returns.
- The list of debit notes names the return without a link while the returns module is off.
