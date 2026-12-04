---
"@endora-commerce/contracts": minor
---

`ModuleManifest.erasureActions`: a module's erasure Commands that no field set carries
(`specs/189-command-middleware/` D-296.13, FR-066, issue #2189). A listed action joins the declared
erasures beside a field set's `erasures`, so it receives the kernel's erasure grant and passes a
catch-all or prefix `admit`. `defineModuleManifest` refuses an action listed twice, or listed both
here and in the same manifest's `ruleCheckActions`.

Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-erasure-admission
