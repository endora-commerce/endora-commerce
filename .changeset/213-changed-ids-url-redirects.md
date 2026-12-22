---
'@endora-commerce/mod-url-redirects': patch
---

Automatic redirects now pick up a change event for the entities that event names, not for every entity of the type. The ids come from the address source's `changedIds`. Named ids are re-checked together with the entities whose address includes theirs. An event that cannot move an address queues no re-check. A source without `changedIds`, or one that cannot say, is still re-checked in full. With CMS pages, a block, template, hook or asset edit no longer starts a pass over every page, and a page edit re-checks only that page and its descendants. The pass every 15 minutes is unchanged.
