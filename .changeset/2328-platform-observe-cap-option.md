---
"@endora-commerce/platform": patch
---

`CommandMiddlewareRegistry` takes an optional `maxObserveInFlight` constructor option and exposes
it as a read-only `maxObserveInFlight` getter. It defaults to `COMMAND_OBSERVE_MAX_IN_FLIGHT`
(1000), which both composition roots keep using, so runtime behaviour is unchanged; a value that is
not a positive integer is refused at construction. The option lets unit tests prove the observe
in-flight cap (FR-023) with a small cap instead of driving a thousand fake timers, which timed out
on loaded runners (issue #2328).
