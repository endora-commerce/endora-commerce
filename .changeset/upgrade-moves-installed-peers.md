---
'@endora-commerce/cli': minor
---

`pnpm run upgrade` moves the libraries pnpm installed by itself. When a release needs a newer version of a library the instance never declared, the command drops the old one from `pnpm-lock.yaml`, so the install resolves it again. When a `package.json` of the instance declares one too low, the command stops before it writes anything and names the command that corrects it. The installed libraries are checked once more before the build and the migrations, also in an upgrade started by an older release.
