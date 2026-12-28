---
"@endora-commerce/mod-quote-requests": patch
---

A share of a quote that `quote_requests.visibility` hides from the administrator now answers its
`404` before it takes any lock. The first read judged only the Organization reach, so the same `404`
came only after the orders lock on the quote's base and both row locks had been taken. Nothing was
revealed either way; the share no longer waits on, or holds, locks for a quote it will refuse.
