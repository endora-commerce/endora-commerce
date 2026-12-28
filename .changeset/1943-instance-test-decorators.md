---
"@endora-commerce/cli": patch
---

A test in an instance can load `backend/test/entities.generated.ts` when an overlay module owns a table. The root `tsconfig.json` that `endora new instance` writes sets `experimentalDecorators`, which is where vitest takes it from for the code under `apps/`. `endora upgrade` adds the line to an existing instance's root `tsconfig.json` and leaves the rest of the file as it is. A file that sets it to `false`, or has no `compilerOptions` to add it to, is reported and not changed.

The admin's build does not read that file, so its bundle is unchanged.
