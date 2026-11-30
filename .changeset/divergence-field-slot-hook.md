---
"@endora-commerce/cli": patch
---

`check:divergence` and `generate` now read `ctx.commandHooks(fieldSlotHook({ … }))`, the form
`fieldSlotHook`'s documentation gives, instead of reporting it as `computed-subject` (#2081). The
call yields the same `command-hook` entries as the literal entries the helper builds: one per
`on` ref, phase `beforeCommit`, with the spec's `id` for one ref and `<id>-<action slug>` for
several. The helper is read when it is imported from `@endora-commerce/platform`, its `id` is a
literal and its `on` is a literal array, passed directly or spread into a literal array. Any
other non-literal argument (a variable, or a spread of an array held elsewhere) is still refused.
The `computed-subject` finding for it now names the unreadable call and lists the forms the
analysis reads.
