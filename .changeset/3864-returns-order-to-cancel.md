---
'@endora-commerce/mod-returns': patch
---

A settled return leaves its order open, and nothing said that the order still had to be cancelled (#3864). While everything on the order was given back, no goods are known to have been sent and the order is neither completed nor closed, the case page now says so, with a link to the order. The order page lists the order's returns and complaints in its sidebar, each with its status and a link. Nothing is cancelled automatically.
