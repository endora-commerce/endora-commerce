---
'@endora-commerce/mod-url-redirects': patch
---

A redirect rule follows the switch of the module that owns its target. A rule that points at a CMS page, a blog post or another module's entity stops applying when that module is switched off, instead of sending visitors to an address that is not found, and applies again when the module is switched back on, also when another rule was saved in between. The serving maps are dropped on each change and compiled on the next read.
