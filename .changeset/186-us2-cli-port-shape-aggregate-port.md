---
"@endora-commerce/cli": minor
---

`port-shape` gains signal 5, every extensible host has its aggregate port: each
`CUSTOM_FIELD_HOST_BINDINGS` row's `aggregatePort` must be a published container name,
registered by the row's `ownerModuleId`, on a port declaring `setCustomFieldValues`
(`aggregate-port-unpublished`, `aggregate-port-not-registered-by-owner`,
`aggregate-port-without-set-custom-field-values`). A caller of `checkPortShape` opts in with the
new `aggregatePortHosts` input (and an optional two-way `aggregatePortLedger`); without it the signal
is off and the result's new `aggregatePortFindings` is empty.

The rule also exports `publishedPortDeclarations(file, text)`, the published ports one source text
declares, so a second reader asks the `Container name:` question the same way. The estate entry of
`check:release-intent` states that its contract-surface comparison is measured against this
repository's own `v*` tags.
