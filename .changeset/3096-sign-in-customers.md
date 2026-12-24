---
"@endora-commerce/mod-customers": patch
---

A private customer who registers keeps the basket and the comparison they had as a guest: `POST /api/v1/customers/register` signs them in and now runs the sign-in steps too, answering the merge as `basketMerge`, as a sign-in does (#3096).
