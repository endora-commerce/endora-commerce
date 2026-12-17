---
"@endora-commerce/cli": patch
---

`endora upgrade` rewrites the admin wiring files — `admin/src/main.tsx`, `admin/vite.config.ts` and `admin/tsconfig.json` — together or not at all. While one of them is edited, none is rewritten, and each file held back is reported with the edited file that holds it. Before, `main.tsx` was rewritten beside an edited `vite.config.ts` and imported an alias only the new `vite.config.ts` provides, which left the admin build unable to resolve it.
