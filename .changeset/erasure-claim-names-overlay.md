---
"@endora-commerce/platform": patch
---

`erasure-owner-mismatch` names the manifest that trespassed (issue #2256). When a deployment overlay
or a package listed an `erasureActions` entry in a namespace a core module declares erasures in,
and its module id sorted first, the composition was refused naming the core module. A core module's
claim on its namespace now wins over a package's, and a package's over a deployment's, so the
refusal points at the overlay's manifest.
