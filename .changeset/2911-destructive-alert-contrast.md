---
"@endora-commerce/admin-kit": patch
---

`Alert` with `variant="destructive"` uses `--danger-soft-fg` on `--danger-soft`, like the other coloured variants, instead of `--destructive` on a tint of itself. Its text goes from 4.23:1 to 7.66:1 (#2911). Props and markup do not change.
