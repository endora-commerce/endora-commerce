---
'@endora-commerce/platform': minor
---

`ctx.erasurePass` (issue #3915): a module that keeps customers' personal data registers its erasure for anonymised accounts as a pass and runs it on its own clock through the handle it gets back. While the module is off, switched off by the operator or disabled by the deployment, the platform runs the pass once a day (queue `platform.erasure-while-off`), and nothing else of the module. The pass offers the accounts it holds data of, and may ask its marked ports for them; the platform hands back those that are anonymised, one by one. One run of a pass at a time, and one account that fails no longer stops the others.

A pass writes only its own module's tables: the platform refuses any other write, on or off, and logs the module and the table. It reaches another module's data only through a port that both manifests mark in `erasurePorts`, also while the port's owner is off. The composition refuses a pass whose module does not declare `keepsPersonalDataWhileOff`, a port without both marks, and a grant of a port the module does not publish. A module that declares the field and registers no pass works as before.
