---
"@endora-commerce/contracts": minor
---

The organization moderation policy (`specs/188-policy-points/` WP-B): `ORGANIZATION_POLICY_POINTS.moderation`,
the first `commutative` policy point, with its input, verdict and decision schemas (`approve` or `hold`,
never `reject`) and a `combine` in which any hold wins. Also the admin read shapes
`organizationModerationSummarySchema`, `moderationEvaluationRecordSchema` and
`moderationEvaluationListResponseSchema`, the optional `moderation` field on `adminOrganizationSchema`,
and the `OrganizationTaxIdValidationResolvedEvent` payload. All additive.
