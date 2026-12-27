---
'@endora-commerce/platform': minor
---

A membership admission check can have a `prepare` method. The kernel calls it once, before `refusals`, when one transaction adds entities to several sales channels, so that the check takes the locks of all of them in one order.
