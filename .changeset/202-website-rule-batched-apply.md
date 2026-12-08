---
"@endora-commerce/mod-product-visibility-rules": patch
---

`@endora-commerce/mod-product-visibility-rules` (`specs/202-product-visibility-rules/`): a website rule's apply and evaluation write a channel's joins and leaves per batch through the kernel's set-based membership writes, with the admissions ledger and the admitted channel status read once per batch instead of per product. Every product still gets its own membership audit row and event.
