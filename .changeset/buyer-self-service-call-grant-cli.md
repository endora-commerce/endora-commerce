---
"@endora-commerce/cli": patch
---

`SEAM_CLASSIFICATION` classifies the new `ctx.buyerSelfServiceCallGrant` and
`ctx.buyerSelfServiceCallCheck` accessors as not seams: each returns a grant or a check the module's
own manifest entitles it to, and any other is refused at composition (issue #2207).
