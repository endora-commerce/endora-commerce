---
"@endora-commerce/test-kit": minor
---

`sealedBuyerSelfServiceGrants(declarations)` on `@endora-commerce/test-kit/command-hooks` seals a
`BuyerSelfServiceGrantRegistry` for a unit test that runs a buyer's own Command on a bare
`CommandBus`: hand `registry` to the bus as `buyerSelfServiceGrants` and `grantOf(action)` to the
Command factory (issue #2172). `composeTestServer` builds and shares one registry as `composeApp`
does. `composeModuleForTest` takes the module's manifest `buyerSelfServiceActions` on `module`,
seals a registry from them unless the test passes `buyerSelfServiceGrantRegistry`, and returns it.
