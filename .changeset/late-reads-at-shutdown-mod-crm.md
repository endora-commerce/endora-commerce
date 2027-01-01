---
"@endora-commerce/mod-crm": patch
---

A shutdown waits for the second look at a placed order or quote request whose commit was still in flight, at most about two seconds. It used to end with the warning *a placed document could not be handled after its commit*.
