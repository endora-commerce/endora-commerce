---
'@endora-commerce/mod-catalog': patch
---

Where two products of a sales channel have the same URL key, the sitemap and the checks of URL redirects now name the product whose page opens. Until now it could be either of the two. This happens when one product has the key set for the channel and the other, with the same Global key, was assigned to the channel later. A product of the channel also opens again where a product outside the channel has its key set there: until now its page answered "not found". No other address changes with the upgrade. The page *URL keys and redirects* of the catalog documentation has a read-only query that lists such products: give the hidden one its own URL key on that channel.
