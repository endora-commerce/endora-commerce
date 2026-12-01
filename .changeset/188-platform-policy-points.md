---
"@endora-commerce/platform": minor
---

Declared policy points (`specs/188-policy-points/` WP-A, #1839). `ModuleContext` gains
`ctx.policyPoint(ref, { default, validate? })`, which returns the evaluator an owner calls, and
`ctx.policyParticipants([{ id, point, decide }])`. Both are **required members** of the
`ModuleContext` interface: code that builds its own `ModuleContext` (a hand-rolled test double, a
custom composition root) must add them, or take the context from `composeModuleForTest`, which
provides both. `./kernel` publishes their types
(`PolicyPointOptions`, `PolicyParticipantEntry`, `PolicyParticipantContext`, `PolicyEvaluator`,
`PolicyEvaluation`, `PolicyTraceEntry`), `currentPolicyParticipant`, `PolicyEvaluationError`
(500 `POLICY_EVALUATION_FAILED`), `PolicyParticipantWriteError` and the composition errors, among
them `PackagePolicyParticipantNotGrantedError` and `InvalidPolicyParticipantGrantError`.

`composeModules` takes `policyRegistry` and `policies` and seals the registry after the form
registry, before the boot phase, with the origin map and installed package names it resolves; it
logs `kernel.policies` once. `CommandBus.run` and `EventBus.emit` now throw
`PolicyParticipantWriteError` when called inside a policy participant. `./composition` gains
`PolicyRegistry`, `policyPointsFrom` and `policyContributionsFrom`; `composeApp` takes
`policyOrder` and `policyParticipantGrants` from the deployment's declaration. `_lifecycle` serves
`GET /api/v1/admin/policy-points` behind `platform.modules.read`, adds the `open-policy-points`
palette action, and `module:status <id>` prints the module's policy blocks.
