---
"@endora-commerce/mod-quote-requests": patch
---

A shutdown waits for the second look at an order whose commit was still in flight, at most about two seconds. It used to end with the warning *an order could not be read again after its commit*.
