---
"@endora-commerce/admin-shell": minor
---

New `/platform/policy-points` screen (`specs/188-policy-points/` FR-015, FR-026), with its AppShell
entry under Platform: every declared policy point with its owner, combiner, budget and failure
treatment, and every participant with its chain position, origin, whether the deployment granted it,
reason codes, live presence and any observed override. Behind `platform.modules.read`.
