---
'@endora-commerce/contracts': minor
---

**The organization merge preview can say whether the requesting administrator may change the combined order-confirmation e-mails** (issue #2169, a follow-up to #2094). `organizationMergePreviewSchema` gains an optional `orderConfirmationEmails: { writable: boolean; permission?: string }`, the new `organizationMergePreviewEmailUnionSchema` (type `OrganizationMergePreviewEmailUnion`). The e-mails are never an offered field, because the merge start always writes the union of both lists, so the answer sits beside `fields` rather than in it. Additive: a preview without it parses as before, and absent means not judged.
