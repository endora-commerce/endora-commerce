---
"@endora-commerce/cli": patch
---

`endora new module --help` and the instance README say what an overlay module can take after spec 190: `--ports`, `--admin`, `--action` and `--entities`. They no longer claim an overlay refuses an admin screen or a published port, and `--ports` names both the package `./ports` form and the overlay `ports.ts` + `providePort` form.
