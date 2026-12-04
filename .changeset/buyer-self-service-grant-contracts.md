---
"@endora-commerce/contracts": minor
---

`ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_UNBOUND`: the Command Bus's 500 for a Command claiming
buyer self-service with anything but the grant the composition minted for its own action — a bare
`true`, a copy, another module's grant (`specs/189-command-middleware/` FR-065, issue #2172). The
`buyerSelfService` option of `CustomerAccountCommandPort.createStandalone` and the input field of
`CustomerAccountCommandPort.create` stay booleans in this change; the same release replaces them
with the caller's grant (D-296.15, issue #2207), and the owner puts its own grant on the Command.
