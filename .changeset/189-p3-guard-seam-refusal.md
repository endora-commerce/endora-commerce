---
'@endora-commerce/platform': minor
'@endora-commerce/cli': minor
---

**Overlay modules can no longer decorate the guard seams** (`specs/189-command-middleware/` FR-052, issue #1841; D-296, narrowing D-156.4; deprecated in 0.113.0).

**Breaking change.** An overlay's `ctx.di.decorate('commandBus' | 'auditLogService' | 'eventBus' | 'emFactory', …)` now fails composition with `GuardSeamDecorationError`, raised before anything is wrapped, so the container keeps the root's own registration. The error names the overlay module, the guard seam and its replacement. Move each wrap before upgrading:

- A wrap that measures or logs writes → an `observe` command middleware.
- A wrap that refuses writes (rate limit, freeze, maintenance) → an `admit` command middleware.
- A wrap that adds a write to one action → a `beforeCommit` command hook, if the owner declares the action hookable.
- A wrap of `eventBus` → `ctx.subscribe`, or an `afterCommit` hook.
- A wrap of `emFactory` → no replacement; ask the owning module for a port.

Decorating another overlay module's registration, a workspace module's in this repository, or any other root-supplied registration (`redis`, `orm`, …) is unchanged. The 0.113.0 divergence report lists every affected decoration as a `deprecated-decoration` warning.

- `@endora-commerce/platform`: the `kernel.decoration.deprecated` warning is gone with the path it described. `DecorationRecord.deprecated` and the `flags` parameter of the decoration `record()` are removed, so code that reads the field no longer compiles (TS2339): drop the read, since only the refused path ever set it. The `kernel.decorations` line no longer carries `deprecated: true`.
- `@endora-commerce/cli`: the `deprecated-decoration` finding of `endora generate` (and of `check:divergence`) has severity `error`, so `endora generate` now exits non-zero over a guard-seam decoration instead of printing it under `warnings:`.
