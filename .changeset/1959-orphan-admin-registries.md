---
"@endora-commerce/cli": patch
---

`endora generate` removes the admin registry of a deployment that no longer exists: `admin/src/deployments/<deployment>.generated.ts`, once `apps/<deployment>/` is gone. It names each file it removes, and `--dry-run` only names them. A file it did not write itself stays, whatever its name.

An overlay manifest that the palette check cannot read fails `endora generate`, and with it the admin's build, only in a deployment that ships an admin screen. In a deployment without one it is a warning.
