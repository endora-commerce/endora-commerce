---
"@endora-commerce/mod-organizations": patch
---

The retention sweep's scrub of a personal organization, `organization.anonymized`, carries the
module's erasure grant (`ctx.erasureGrant`, issue #2171), so it still passes a deployment's
catch-all `admit` after the Command Bus started refusing an erasure without its grant.
`makeAnonymizePersonalOrganizationCommand` takes an optional `erasure`, and
`PersonalOrganizationService` an optional sixth constructor argument, the grant.
