---
'@endora-commerce/cli': patch
---

`pnpm run upgrade` stops on a `pnpm-lock.yaml` written by pnpm 8 or older, which does not say which libraries are installed, and names the way out: `pnpm install` with pnpm 9 or later. An `overrides` entry for a library that the release marks optional and the instance does not use no longer stops an upgrade.
