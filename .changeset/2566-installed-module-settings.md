---
'@endora-commerce/platform': patch
---

`module:install` on a module that is already installed now reconciles its settings and refreshes its lifecycle projections (translation bundles, command-palette actions) instead of returning before doing anything. In an instance every core module is an installed package, which the boot settings reconcile skips, so a setting a release added to an installed module's manifest was never written and the admin API answered `404 SETTING_NOT_REGISTERED` for it. `endora upgrade --finish` runs `module:install --all`, so an upgrade now registers those settings, and running it once on an instance already upgraded to 0.114.0 or 0.115.0 adds the ones it missed. Migrations and install hooks still run only on the first install, and the registration row is not changed. The command prints the settings it reconciled for such a module instead of "already installed (no-op)".
