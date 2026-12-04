---
"@endora-commerce/cli": patch
---

`SEAM_CLASSIFICATION` classifies the new `ctx.buyerSelfServiceGrant` accessor as not a seam: it
returns the grant of a buyer-self-service action the module's own manifest lists, and another
module's is refused at composition (issue #2172).
