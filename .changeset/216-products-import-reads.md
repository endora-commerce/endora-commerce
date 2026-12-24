---
"@endora-commerce/mod-catalog": patch
---

A products import, or a scoped write through `catalogProductCommandPort`, reads a product's gallery, attachments and packaging units only when a cell names one. A file without such cells is checked and applied faster.
