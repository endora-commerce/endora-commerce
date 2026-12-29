---
"@endora-commerce/cli": minor
---

**Breaking.** For the author of a module package: `endora check` runs the new rule `check:query-builder-scope` and fails when `em.createQueryBuilder(Entity)` over an entity with a tenant filter does not take the filters. MikroORM applies them to `em.find*` by itself, but to a query builder only on request. Write `await qb.applyFilters()` before the statement runs. Where a statement is meant to go through every organization, such as a worker's sweep, write `// unfiltered-query-builder: <what the statement is for>` above it. An entity of another package counts as one with a filter.
