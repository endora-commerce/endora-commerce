---
"@endora-commerce/cli": patch
---

`SEAM_CLASSIFICATION` classifies the new `ctx.erasureGrant` accessor as not a seam: it returns the
grant of an erasure the module itself declares, and another module's is refused at composition
(issue #2171).
