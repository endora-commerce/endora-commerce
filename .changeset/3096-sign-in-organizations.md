---
"@endora-commerce/mod-organizations": minor
---

A completed customer sign-in runs the steps modules registered in the new `customerSignInStepRegistry` port, so a generated instance does what this repository's own composition did. A failing step is logged as `customer_sign_in_step_failed` (before: `cart_merge_on_login_failed`) and stops neither the sign-in nor the other steps. The sign-in answers `basketMerge` instead of `cartMerge`. `organizationsLoginHook` is deprecated; a composition that contributes it keeps working, and its basket merge is not repeated (#3096).
