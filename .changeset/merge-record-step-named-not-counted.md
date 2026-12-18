---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": minor
"@endora-commerce/mod-catalog": minor
"@endora-commerce/mod-organizations": minor
---

A merge record read by an administrator whose product visibility is restricted names the `catalog` step without its moved count.

- New `recordMergeStepViewSchema` and `recordMergeRecordViewSchema` (types `RecordMergeStepView`, `RecordMergeRecordView`): a merge record as an admin route answers it, where a step may leave out `movedCount` and carry `narrowed: true`. `organizationMergeViewSchema` (`OrganizationMergeView`) now extends `recordMergeRecordViewSchema`, so code that reads its steps' `movedCount` as a `number` must allow for its absence. `recordMergeStepSchema`, `RecordMergeRecord` and every port that returns a merge record keep the count.
- `MergeParticipant` gains the optional `countsNarrowedFor(viewer)`, and `RecordMergeService` gains `narrowForViewer(records, viewer)`: a step whose present participant answers `true` is answered without `movedCount` and with `narrowed: true`. The stored record keeps the full count.
- `GET /api/v1/admin/organization-merges/:mergeId`, the merge list and the start, resume and cancel answers apply it for the requesting administrator. Unrestricted administrators, and everyone while `product_visibility_rules` is off, get the records as before. The organization merge screen shows such a step without a count.
