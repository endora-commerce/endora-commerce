---
'@endora-commerce/test-kit': minor
---

`composeModuleForTest` answers `erasurePassRegistry`: `runWhileOff()` does what the platform's daily job does for a module that is off (issue #3915). `composeModuleForTest`'s `registryCache.setSwitchedOff(ids)` switches modules off for a test.
