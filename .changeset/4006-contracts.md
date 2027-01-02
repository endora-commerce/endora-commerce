---
"@endora-commerce/contracts": patch
---

`settlementMissingCodeSchema` gains `seller_data`: the settlement would issue a debit note for damages, and the seller's company data it needs is not filled in. `SettlementMissingCode` is extensible, so a consumer that does not know the value keeps showing the figures and lets the settlement's own refusal say what is missing (#4006).
