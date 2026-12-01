---
"@endora-commerce/test-kit": minor
---

New subpath `@endora-commerce/test-kit/policies` (`specs/188-policy-points/` FR-018):
`evaluatePolicyPointForTest`, `expectPolicyParticipantConformance` (with and without the
participant, failing on an invalid decision, a budget overrun, a write attempt, an undeclared reason
code, an undeclared `chain` override and, given bundles, a missing en or pl reason label),
`expectCommutativeCombine` and `sealedPolicyRegistry`. `composeTestServer` wires the policy registry
as `composeApp` does and takes `policyOrder` and `policyParticipantGrants`.
