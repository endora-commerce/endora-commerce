---
"@endora-commerce/mod-promotions": minor
---

The pickers of the promotion rule builder (sales channels, customer groups, Organizations, categories, payment methods, delivery methods) list the shop's records on every installation. An instance made with `endora new instance` had empty pickers, because only this repository's own composition filled them. The sales channel picker lists every channel, ordered by code; it stopped at 20. The payment or delivery method picker is empty while its module is off. A composition that contributes `promotionRuleTargets` keeps its own sources (#3112).
