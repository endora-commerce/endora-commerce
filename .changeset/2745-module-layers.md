---
"@endora-commerce/cli": minor
---

`endora check` runs `check:module-layers` over a module package: a file of the admin layer (`src/admin/`, `src/admin-ui/`) may not import the backend layer (`src/backend/`) or the reverse, tests included, and a neutral layer (`src/document/`, `src/neutral/`) imports only pure code and `@endora-commerce/contracts` (#2745).
