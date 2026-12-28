---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-url-redirects': patch
---

Saving a product's texts, images, stock or attributes no longer recompiles the redirects of every sales channel. They are recompiled after a change that can move an address or change who may see it. A module that registers an address source can say the same for its own events through the optional `mayChangeCompiled`; without it, every change event compiles, as before.
