---
"@endora-commerce/platform": minor
---

New `EventBus.waitFor(work, { eventName, subscriber })`: an event handler that leaves work running after it returns hands it to the bus, and `composition.dispose()` waits for that work as it waits for a running handler, for at most 10 seconds. A handler that leaves no work behind changes nothing.
