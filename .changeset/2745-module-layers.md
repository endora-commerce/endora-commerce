---
"@endora-commerce/cli": minor
---

**Breaking.** For the author of a module package: `endora check` runs the new rule `check:module-layers` and fails when a file of the admin layer (`src/admin/`, `src/admin-ui/`) imports the backend layer (`src/backend/`), or the reverse, tests included, whether by a relative path, by the package's own name, as a type, through `import()` or through `vi.mock`. It also fails when a file of a neutral layer (`src/document/`, `src/neutral/`) imports anything but pure code of its own layer, the package's own JSON and `@endora-commerce/contracts`, or names an import path that is not a string. Move a test to the layer that runs the code it tests, or move code that both layers run into `src/neutral/` (#2745).
