---
"@endora-commerce/platform": patch
---

`migrate` says which deployment's extension columns it is about to mark orphaned. A run without `DEPLOYMENT`, or under another one, does not see the overlay modules of the deployment the database belongs to, and marks the `x_*` columns they declared as orphaned. It now prints a notice before it does: the deployment, its modules and how many columns and indexes each has. What the run does is unchanged: it drops nothing, and a `migrate` under that deployment attaches the columns again.
