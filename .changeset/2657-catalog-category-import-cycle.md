---
'@endora-commerce/mod-catalog': patch
---

Issue #2657 — a categories import refuses a file whose parent links, applied together with the existing tree, would form a cycle: two categories named as each other's parent, a category named as its own parent, or a category put under one of its own subcategories. The file applies nothing, like a file with any other rejected row, and each row whose link closes a cycle is reported with `code: 'CATEGORY_MOVE_CYCLE'` and a `reason` starting `CATEGORY_MOVE_CYCLE: `, the code a category move is refused with. The file is judged by the tree it leaves, so a re-parenting that is acyclic once every row applies is still accepted. The check runs inside the category-tree lock the import already takes.
