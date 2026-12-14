---
"@endora-commerce/platform": minor
---

`composition.dispose()` now waits for the event handlers that are already running before it disposes the container. Before, a handler still running at shutdown failed on its first resolution of a port or `em` (awilix 14 refuses uncached resolutions while a container disposes), and its write, notification or enqueued job was lost without redelivery.

- `EventBus.drain({ timeoutMs })` is new. From the call on, the bus starts no dispatch: an event emitted afterwards, including one a running handler emits, is logged and not delivered. A dispatch already started runs its remaining handlers, and the drain waits for it, bounded by `timeoutMs` (10 seconds by default). When the bound is hit, the handlers still running are logged and returned by event name and subscriber, and an unfinished dispatch skips the handlers it has not reached. The bus does not reopen.
- `EventBus.on(eventName, handler, { subscriber })` takes an optional third argument that names the subscription in those log lines. `ctx.subscribe` passes the module id. Without it, the handler's function name is used.
- `composition.dispose()` now runs in this order: drain the workers, drain the event bus, drop the modules' subscriptions, dispose the container, close Redis and the ORM. `app.close()` does not drain the bus, because HTTP requests still in flight there emit events that are still delivered.

For module authors: a handler must not count on a follow-up event it emits during shutdown. See the kernel page's *Shutdown order*.
