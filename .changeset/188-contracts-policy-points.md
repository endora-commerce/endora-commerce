---
"@endora-commerce/contracts": minor
---

Declared policy points (`specs/188-policy-points/` WP-A, #1839). New exports from `policy-points.ts`:
`definePolicyPoint` and the `PolicyPointRef` / `ChainPolicyPoint` / `CommutativePolicyPoint` types an
owner publishes a decision with, `toPolicyPointDeclaration`, `PolicyPointDeclarationSchema`,
`PolicyContributionDeclarationSchema`, `policyReasonLabelKey`, the `POLICY_POINT_ID_RE`,
`POLICY_PARTICIPANT_ID_RE` and `POLICY_REASON_CODE_RE` grammars, the budget bounds, and
`PolicyPointPlanResponseSchema` for `GET /api/v1/admin/policy-points`.

`ModuleManifestSchema` gains two optional fields, `policyPoints` (on a point's owner) and
`policyContributions` (on a contributor); `defineModuleManifest` refuses a point not prefixed by the
manifest id, a point listed twice, a duplicate `(point, id)` contribution and a contribution to the
module's own point. `DeploymentDivergenceDeclarationSchema` gains two optional fields,
`policyOrder` and `policyParticipantGrants` (with `PolicyParticipantGrantSchema`: `moduleId`,
`packageName`, a 20–800 character `reason`); a typed `divergence.ts` needs no change. `DivergenceKind`
and `DivergenceDetail` gain `policy-participant` and `policy-participant-grant`, so an exhaustive
`switch` over them needs the two new cases. `ERROR_CODES` gains `POLICY_EVALUATION_FAILED`.
