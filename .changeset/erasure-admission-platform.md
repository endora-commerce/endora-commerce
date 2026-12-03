---
"@endora-commerce/platform": minor
---

A declared erasure now passes a catch-all command-middleware `admit` (owner ruling D-296.11 of
2026-12-03, issue #2161). An `admit` whose `actions` is `'*'` or a prefix no longer matches a
Command an owner lists in its field set's `erasures` — today `customer_account.anonymized` and
`organization.anonymized` — nor any Command running under one; only an `admit` that lists the action
exactly can refuse it, which is how a deployment keeps a legal hold. `observe` still runs, and
`ADMISSION_EXEMPT_ACTIONS` is unchanged. In 0.113.0 such a rule (a maintenance switch, a rate limit)
made the retention sweep fail on every tick and anonymise nothing.

- `FormRegistry.erasureActions()` answers the erasures the form seal validated, and the composer
  seals the form registry before the command-middleware registry and hands them over as
  `CommandMiddlewareCompositionInput.erasureActions`.
- Each `kernel.command-middleware` plan entry carries `erasures`, the erasures it names exactly, and
  each `admit` that names one logs `kernel.command-middleware.erasure-admission` (`warn`) at boot.
- `isCommandAdmissionRefusal(error)` on `@endora-commerce/platform/commands` tells a
  `CommandRefusedError`, `COMMAND_ADMISSION_FAILED` or `COMMAND_ADMISSION_TIMEOUT` from any other
  failure.

Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-erasure-admission
