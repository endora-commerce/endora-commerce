---
"@endora-commerce/contracts": minor
---

`ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_UNBOUND`: the Command Bus's 500 for a Command claiming
buyer self-service with anything but the grant the composition minted for its own action — a bare
`true`, a copy, another module's grant (`specs/189-command-middleware/` FR-065, issue #2172). The
`buyerSelfService` option of `CustomerAccountCommandPort.createStandalone` and the input field of
`CustomerAccountCommandPort.create` are unchanged booleans; their documentation now says the owner
puts its own grant on the Command.
