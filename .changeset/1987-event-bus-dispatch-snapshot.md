---
"@endora-commerce/platform": patch
---

`EventBus` now dispatches an event to the handlers that were subscribed when the dispatch began and are still subscribed when it reaches them, inside a `run` scope and outside one. A handler subscribed with `on` while an earlier handler is still awaited no longer receives the event in flight, and a handler unsubscribed before its turn is not called. Removing a handler during a dispatch, including a handler that removes itself, no longer makes the dispatch skip the next one. The function returned by `on` removes its own subscription only, so calling it again is a no-op.
