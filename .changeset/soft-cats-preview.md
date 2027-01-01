---
"@endora-commerce/admin-kit": patch
"@endora-commerce/mod-orders": patch
---

Distinguish failed API fetches from HTTP refusals in the admin client. Let administrators submit valid orders when the pricing preview is unavailable, with a retry option, while keeping server refusals blocking.
