---
"@endora-commerce/mod-crm": patch
"@endora-commerce/contracts": patch
---

`opportunityCommandPort.setCustomFieldValues` now behaves like its sibling ports (issue #1990).

- **`expectedVersion` is honoured.** The method runs `crm.opportunity.update`, whose admin route
  checks `If-Match`, so a stale `expectedVersion` is now refused with `409 VERSION_CONFLICT`, as on
  `update`. The check runs under the Opportunity's row lock, before the caller's `merge` runs.
  Before this release the option was ignored, so the write went through and the version moved on.
  A caller that does not send `expectedVersion` sees no change. A malformed value (not a
  non-negative integer) is refused with `422 VALIDATION_FAILED`, as on `update`.
- **A merge that changes nothing writes nothing.** When `merge` returns the bag it was given, the
  method records no audit entry, does not bump the version and stores no value change. This is how
  `projectCommandPort` and the catalog ports already behave. A worker that syncs often no longer
  fills the Change history with empty `crm.opportunity.update` entries. The admin
  `PATCH /opportunities/:id` is unchanged.

The `OpportunityCommandPort` JSDoc in `@endora-commerce/contracts` now says both.
