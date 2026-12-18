---
"@endora-commerce/mod-organizations": patch
---

A custom organization role may not take a predefined role's name (Administrator, Member) in any language enabled on the Languages screen, as translated on the Translations screen; before, only the English and Polish names were refused (`409 ORGANIZATION_ROLE_NAME_TAKEN`). An existing custom role whose name now matches keeps it, and is refused only when saved with that name.
