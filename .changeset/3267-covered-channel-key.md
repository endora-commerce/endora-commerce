---
'@endora-commerce/mod-catalog': patch
---

A product's URL key for a whole sales channel no longer answers "not found" once every language of the channel has a key of its own. While `seo` is on, the old address leads to the product's new address with a permanent redirect, in every language of the channel. The same holds for the Global key when the languages get their own keys one save after another: until now only the language changed last kept a redirect. The key stays the product's, so no other product of the channel can use it.

**An address that already answers "not found" for this reason is not repaired by the upgrade.** For a Channel key that can be the case since 0.117.0, for a Global key also from earlier releases. To repair one, let one language of the channel use the shared key again ("Use value from *parent scope*"), save, then give it its own key again and save. The address then leads on in every language. A rule in URL redirects does it too. The upgrade does not add these redirects itself, because it cannot tell them from the ones an operator removed on purpose.
