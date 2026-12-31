---
'@endora-commerce/platform': minor
---

`ctx.erasurePass` (issue #3915): a module that keeps customers' personal data registers its erasure for anonymised accounts as a pass and runs it on its own clock through the handle it gets back. While the module is off, switched off by the operator or disabled by the deployment, the platform runs the pass once a day (queue `platform.erasure-while-off`), and nothing else of the module. A pass may name ports it needs also while their owner is off; they are open for that run only. One run of a pass at a time, and one account that fails no longer stops the others.

The composition refuses a pass whose module does not declare `keepsPersonalDataWhileOff`, and a named port the manifest does not declare. A module that declares the field and registers no pass works as before.
