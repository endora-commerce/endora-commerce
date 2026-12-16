---
"@endora-commerce/platform": patch
---

`ModuleLifecycleOrchestrator` writes the `module.dependency_blocked` audit entry of a refused install, uninstall or disable through one private recorder. The entry, its `stateAfter`, its place before the `LifecycleError` and the error itself are unchanged.
