---
'@endora-commerce/cli': patch
'@endora-commerce/platform': patch
---

`endora new module`, run inside an instance, lists `pnpm -C backend run build` before `pnpm run module:install`. Every `module:*` command refuses an overlay module that was never compiled, so the first command the scaffold used to print always stopped with exit code 65. The step that translates `i18n/pl.json` now comes before the build too, because the build is what copies the translations to where the installation reads them. That refusal now names the same command, in place of `pnpm run build`: the root build goes on to the admin and stops there while `divergence.ts` has no reason for the port or the screen a new module adds.
