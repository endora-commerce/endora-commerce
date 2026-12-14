---
"@endora-commerce/platform": minor
"@endora-commerce/mod-webhooks": patch
---

`awilix` moves from 13 to 14. awilix 14 refuses every resolution of something not already built while a container is disposing, and rejects a second `dispose()` while the first runs. The composition's shutdown is reordered around that:

- `app.close()` now drains every worker a module attached through `ctx.worker`, including those attached inside a `ctx.routes` body, in a `preClose` hook — before the modules' `onClose` hooks close their producer queues, and while the container still resolves. An in-flight job (a webhook delivery recording itself, for one) finishes instead of failing and being retried.
- `composition.dispose()` drains the workers again, drops the modules' event-bus subscriptions, disposes the container and then closes Redis and the ORM. It is idempotent: a second call while the first runs waits for the same shutdown.
- `ComposedModules.workers()` is new: the composition's live list of workers attached through `ctx.worker`. `sink.workers` stays the registration-pass copy.

For module authors: a registration's `.disposer(...)` should close only what that registration owns. Once the container is disposing it no longer builds anything new, so a disposer that resolves a service or a port through the container gets an `AwilixResolutionError`. The `webhooks` worker keeps its disposer as a backstop. See the kernel page's *Shutdown order* and the 0.116.0 upgrade notes.
