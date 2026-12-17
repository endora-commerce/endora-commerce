---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": minor
"@endora-commerce/mod-catalog": minor
"@endora-commerce/mod-organizations": minor
---

An organization merge preview counts only the products the requesting administrator sees.

- `MergePreviewInput` gains an optional `viewer: MergeViewer` (`{ adminUserId }`), and `MergeParticipantPreview` and the preview's participants (`recordMergePreviewSchema`) an optional `narrowed: true`. A participant may narrow `counts` and `deletedCounts` to what the viewer sees; its refusals, conflicts and warnings are never narrowed. A participant that ignores the viewer is unaffected.
- `RecordMergeService.preview(hostType, survivorId, loserId, options?)` takes an optional `{ viewer }`, passed to the participants only, never to the host. The runner's re-count and `organizationDetailsPort.previewMerge` pass none and keep totals.
- The `catalog` participant counts, for a viewer whose product visibility scope narrows, only the product audience lists of products they see, and answers `narrowed: true`; without a viewer, or for an unrestricted one, its statements and counts are unchanged. Its merge batches still move every row.
- `POST /api/v1/admin/organizations/:id/merge-preview` and the merge start count for the requesting administrator. The `organization.merge.start` audit entry records the counts that administrator was shown in `participantCounts`, and adds `participantCountsNarrowed`, the sorted module ids that narrowed, only when one did.
