---
'@endora-commerce/mod-returns': patch
---

Issue #1365 — a return settled after the invoice sends its corrective invoice the line's whole default share of the order discount, whatever amount was approved, instead of a share scaled to the approved amount. The correction credits the returned goods at the approved amount plus that share, at their VAT rate, and the share on the 0 % discount line, so what was withheld stays at the goods' rate and the corrected invoice splits VAT the same way as an invoice issued after the same return. The correction's total, the refund and the credit are unchanged. The settlement and the returns read port take the figure from one helper, `returnedLineDiscount`; `carriedDiscount` is removed.

**Behaviour change on upgrade.** It applies to new corrections only: a correction for a return approved below its default now shows more VAT credited at the goods' rate and a larger discount-line credit, for the same total. Corrections issued before the upgrade are not changed, and a later correction of the same invoice is never refused because of them.
