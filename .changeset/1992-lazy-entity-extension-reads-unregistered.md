---
"@endora-commerce/platform": patch
---

`lazyEntityExtensionReads` treats a container with nothing registered under `entityExtensionReads` as a composition with no loader: a read naming an `include` is refused `422 ENTITY_EXTENSION_UNCLAIMED` rather than failing with a container resolution error, in a composition root that builds neither `composeApp` nor `composeTestServer`. A registered service whose own dependencies fail to resolve, and any other error, still fail the read (issue #1992).
