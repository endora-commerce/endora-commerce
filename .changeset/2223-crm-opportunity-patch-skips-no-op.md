---
"@endora-commerce/mod-crm": patch
"@endora-commerce/contracts": patch
---

An edit of a CRM Opportunity that changes nothing now writes nothing (issue #2223, follow-up to
#1990).

- **`PATCH /api/v1/admin/crm/opportunities/:id` and `opportunityCommandPort.update`** skip an edit
  whose every field equals the stored one, or that names no field: no `crm.opportunity.update`
  audit entry, no version bump, no value-change row, so nothing new in the Change history. The
  route answers `200` with the Opportunity as it is. A field counts as equal in the form it is
  stored in: a title the schema trims, an amount such as `120.5` against a stored `120.50`, the same
  tag set in another order, the same custom-field values.
- **The version no longer moves on such an edit.** Before this release a no-op `PATCH` bumped the
  version. Now the `ETag` it answers is the one sent, so a client keeps the same `If-Match` for
  its next edit. A client that expected the version to move after every save must read the
  answered `ETag` instead of computing it.
- **`If-Match` and `expectedVersion` are still checked first**: a no-op edit with a stale version
  is refused with `409 VERSION_CONFLICT`, as any edit is.
- A body whose `extensions` envelope carries at least one slot module's values is still an edit:
  the version moves and the entry is recorded, as before. An empty envelope (`extensions: {}`)
  counts as absent.
- `crm.opportunity.update`'s `beforeCommit` hooks still run on an edit that changes nothing, and
  its `afterCommit` outbox rows are still written, with empty `changedFields` and
  `changedCustomFields`, as they were before this release.

`setCustomFieldValues` already skipped a no-op merge (#1990). The admin route, `update` and
`setCustomFieldValues` now share that rule. The `OpportunityCommandPort` JSDoc in
`@endora-commerce/contracts` says so.
