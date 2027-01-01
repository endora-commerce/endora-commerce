---
"@endora-commerce/test-kit": patch
---

`teardownTestServer` waits for the event handlers a test left running before it disposes the container, as `composition.dispose()` does, for at most 10 seconds. A handler that failed after its file had ended could end the whole run with vitest's `EnvironmentTeardownError`.
