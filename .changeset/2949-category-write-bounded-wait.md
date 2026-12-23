---
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-import-export": patch
---

Saving a category no longer waits without limit while another transaction, usually a categories file, holds the same category (#2949). Every category write waits up to 30 seconds and is then refused with `409 CATEGORY_TREE_BUSY`, whose message now covers any change of the category or the tree; nothing is changed, and the write can be repeated. URL key writes keep their shorter wait and their own codes.
