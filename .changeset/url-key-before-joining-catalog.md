---
'@endora-commerce/mod-catalog': minor
---

A module can store a product's URL key for a sales channel before the product joins it, with a `urlKey` cell of `catalogProductCommandPort.applyScopedValues`. Until now that cell was refused with `SCOPE_INVALID`, so a product whose key was taken there could not be added through the ports. Every other cell of such a channel is still refused (#4033).
