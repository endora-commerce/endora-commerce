---
'@endora-commerce/mod-organizations': patch
---

**The merge freeze also holds re-parenting a child off the organization being merged away** (issue #2314, `specs/192-organization-merge/research-2294.md` §0). The module now declares `Organization.parentId` as a `re_point` reference of its own `host-structure` merge participation. While an Organization merge runs, `organization.move` of a child of the loser to another parent (`POST /api/v1/admin/organizations/:id/parent`, or `organizationCommandPort.setParent`) is refused `409 RECORD_MERGE_IN_PROGRESS` with `details.mergeId`, to the survivor or to any third organization; retry it once the merge has completed. A new organization created under the frozen loser is refused the same way.

Merge outcomes do not change: the host's structure step still moves the loser's children under the survivor, and stays the only writer of that re-point, recorded in its `organization.merge.structure` audit entry with the merge id. No migration, no new error code, no signature change.
