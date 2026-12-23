---
"@endora-commerce/mod-catalog": patch
---

Moving a category no longer waits without limit while a categories file with a `parent_slug` column is imported (#2811). A move waits for up to 30 seconds and is then refused with `409 CATEGORY_TREE_BUSY`; nothing is changed, and it can be repeated. A categories file with that column waits as long for a move or another such file, and is then refused as a whole with `409 CATEGORIES_IMPORT_IN_PROGRESS`.
