---
"@endora-commerce/test-kit": minor
---

`sealedBuyerSelfServiceCallGrants({ owners, calls })` on `@endora-commerce/test-kit/command-hooks`
seals a caller-grant registry and hands out a caller's `grantOf(moduleId, action)` and an owner's
`checkOf(action)` (issue #2207). `composeModuleForTest` takes it as
`buyerSelfServiceCallGrantRegistry` and returns it; a module whose manifest lists
`buyerSelfServiceCalls` needs one. `composeTestServer` seals it from the manifests as `composeApp`
does.
