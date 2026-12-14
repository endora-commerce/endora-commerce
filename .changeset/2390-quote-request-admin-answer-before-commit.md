---
"@endora-commerce/mod-quote-requests": patch
---

An operator's quote request write — create on a customer's behalf, modify, share, change parties, approve, cancel and assign — builds its answer before the change is saved. A write that cannot build its answer now saves nothing and answers the error, so retrying a create that answered an error makes one quote request rather than two; a write that was saved always answers success. The answer is the same full quote request as before, and the create's availability `warnings` are unchanged.
