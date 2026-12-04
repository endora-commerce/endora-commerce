---
"@endora-commerce/test-kit": minor
---

`sealedErasureGrants(erasures)` on `@endora-commerce/test-kit/command-middleware` seals an
`ErasureGrantRegistry` for a unit test that runs a declared erasure on a bare `CommandBus`: hand
`registry` to the bus as `erasureGrants` and `grantOf(action)` to the Command factory (issue #2171).
`composeTestServer` builds and shares one registry as `composeApp` does, and `composeModuleForTest`
takes an optional `erasureGrantRegistry` and returns the one the module asked.
