---
"@endora-commerce/mod-i18n": patch
---

`pnpm run cli _i18n reload` (in this repository `pnpm --filter backend run i18n:reload`) now runs the same bundle reload as the boot reconcile and the admin "Reload translations" button: overrides follow each module's `renames.json`, an override whose English base changed is marked `base_changed`, and every running backend drops its translation snapshots so it serves the new text without a restart. Before, the command refreshed `translation_bundles` only.
