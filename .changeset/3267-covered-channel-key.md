---
'@endora-commerce/mod-catalog': patch
---

A product's URL key for a whole sales channel no longer answers "not found" once every language of the channel has a key of its own. While `seo` is on, the old address leads to the product's new address with a permanent redirect, in every language of the channel. The same holds for the Global key when the languages get their own keys one save after another: until now only the language changed last kept a redirect. The key stays the product's, so no other product of the channel can use it.

Redirects are written when a key changes. An address that already answers "not found" for this reason leads on again only after its keys are changed once more, or with a rule in URL redirects.
