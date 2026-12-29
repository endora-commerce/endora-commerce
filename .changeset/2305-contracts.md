---
"@endora-commerce/contracts": patch
---

The manifest fields `fieldSets`, `adminForms`, `formOverrides` and `inputControls` are now held to the deprecation rule by the release check. A module author who writes one of them sees its removal, or a narrower schema, announced a release ahead with the replacement named, as for `hookableActions`; before, such a change could ship unreported (#2305).
