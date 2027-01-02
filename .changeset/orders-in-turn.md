---
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-i18n": patch
---

Orders placed at the same time are handled in the order they came, whether it comes from the storefront, an operator, the order API or `orderCommandPort.place`. A buyer whose order waits longer than 10 seconds reads that nothing was ordered or charged and can try again.
