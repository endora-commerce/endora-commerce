---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
---

Deleting or switching off URL redirects now warns first when another old address would then take two redirects, and names that address. The warning never blocks the change. An import's dry run says the same on the row that causes it. The admin API answers the check at `POST /rules/bulk/validate`, and the warning `KEEP_REMAINDER_CHAIN_LEFT` carries the address as `details.source`.
