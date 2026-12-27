---
'@endora-commerce/mod-catalog': patch
---

The number of products of a listing narrowed by an attribute no longer takes seconds in a large catalogue (issue #3480). Over 50,000 products, one attribute filter reached the 5-second limit and the page showed no number; it now takes 0.4 s. A category with two attribute filters took 2.5 s and now takes 0.6 s.
