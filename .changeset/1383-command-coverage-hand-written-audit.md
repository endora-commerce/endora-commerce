---
"@endora-commerce/cli": minor
---

`check:command-coverage` (and `endora check` over a module package) no longer counts an audit row written by hand as coverage for a write. Every unit that writes an audit entry by hand — `auditLog.record(...)`, `recordAuditFromContext(...)`, a `.audit` recorder, or a helper that calls one of them — is reported with the new finding kind `hand-written-audit`, whether or not the unit also writes; that includes a route that runs a Command through a port and then writes a second row. `FindingKind` in `@endora-commerce/cli/rules/command-coverage.js` gains the member. Run the write as a Command. A row about a different object, written on a Command's own transaction, takes a `command-coverage-ignore: <reason>` where it is written; a caller of a marked helper is not reported, and an audit row now counts as a write for the stale-marker sweep.
