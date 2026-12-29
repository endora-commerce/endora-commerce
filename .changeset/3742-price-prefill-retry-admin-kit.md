---
"@endora-commerce/admin-kit": patch
---

`ApiError` carries the refused response's `headers` (a `Headers`, empty for an error built by hand), so a screen can read the `Retry-After` of a `429` and wait as long as the server asks (issue #3742). The constructor takes them as an optional third argument; existing calls are unchanged.
