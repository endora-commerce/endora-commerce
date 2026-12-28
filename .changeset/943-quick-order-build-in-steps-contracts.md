---
'@endora-commerce/contracts': minor
---

`quickOrderPreviewSchema` takes an optional `stepVerdictLines`: the file lines the last step of a quick-order cart build gave a verdict, at most 200 positive whole numbers (issue #943). The storefront writes it with the preview after a step, so the step's report names those lines and no others, and drops it on any other write. A preview without it reads as before.
