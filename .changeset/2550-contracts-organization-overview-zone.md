---
"@endora-commerce/contracts": minor
---

A new admin zone, `organization.detail.overview`, is declared in `AdminZoneNameSchema`: the stack of
panels on the organization detail's Overview tab, directly under the moderation panel. Its props
are the new `OrganizationDetailOverviewZoneProps` — `OrganizationDetailZoneProps`
(`{ organizationId, saveSession }`) plus `status: OrganizationStatus`, the organization's current
status — so a contribution can render only while the organization is `pending_verification`. A
module adds a panel with `zoneComponent('organization.detail.overview', …)`. Code that maps every
`AdminZoneName` (a `Record<AdminZoneName, …>` or an exhaustive `switch`) has one more member to
cover.
