---
'@endora-commerce/contracts': minor
---

**The organization merge preview carries, per offered field, whether the requesting administrator may change it** (issue #2094, `specs/193-admin-form-extensions/` T107, D-300.28). `organizationMergePreviewResponseSchema` now wraps the new `organizationMergePreviewSchema`, the record-merge preview whose `fields` entries are `organizationMergePreviewFieldSchema`: `{ code, survivor, loser, default, writable? }`. `writable` is `false` when taking the duplicate's value would change an organization field-set key whose effective `writePermission` the administrator lacks. It is absent where nothing was judged, so a reader that ignores it is unaffected, and a `RecordMergePreview` still satisfies `OrganizationMergePreview`. New exports: `organizationMergePreviewSchema`, `organizationMergePreviewFieldSchema` and `OrganizationMergePreviewField`.
