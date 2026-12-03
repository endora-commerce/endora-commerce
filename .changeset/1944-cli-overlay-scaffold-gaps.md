---
"@endora-commerce/cli": patch
---

Two overlay-scaffolding gaps left after `endora new module --entities` (#1852):

- `endora generate` no longer drops overlay entities from the test entity index
  (`backend/test/entities.generated.ts`) without saying so. When no deployment is selected — several
  directories under `apps/` and no `DEPLOYMENT` in `.env`, or a `DEPLOYMENT` naming no directory —
  the index still names no overlay module, and the run now prints an `omitted` line. That line names
  each skipped deployment and its overlay modules that own a table, and says to set
  `DEPLOYMENT=<one of them>`. It is also in `GenerateResult.omitted`. The run is not refused, so
  an instance that uses no overlay keeps its one-command flow.
- `endora new module --entities` in an instance stamps the module's first migration with the
  next stamp none of the deployment's overlay migrations already uses, the same way
  `endora new migration` stamps the next one. Ordering is per module, so this only keeps the
  stamps tidy. `migrationStampFor(now, taken?)` takes the taken stamps as a new optional second
  argument; without one it behaves as before.
