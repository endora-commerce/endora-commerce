---
"@endora-commerce/cli": minor
---

The divergence report records an overlay module's `policyContributions` as `policy-participant`
entries and a deployment's `policyParticipantGrants` as `policy-participant-grant` entries, both at
rung 3 (`specs/188-policy-points/` FR-016). A grant carries its own reason; a `reasons` key for one
is `stale-reason`. Two new findings: `unowned-policy-point` (a contribution or grant naming a point
no manifest declares) and `policy-grant-not-a-package` (a grant naming a core or overlay module).
`DivergenceInput` gains optional `policyPoints` and `coreModules`; `SEAM_CLASSIFICATION` classifies
`policyParticipants` and `policyPoint`.
