---
"@endora-commerce/mod-organizations": patch
---

A custom organization role may not take a predefined role's name (Administrator, Member) in any language enabled on the Languages screen, as translated on the Translations screen; before, only the English and Polish names were refused (`409 ORGANIZATION_ROLE_NAME_TAKEN`). Existing roles keep working: only a new role, or a rename, is checked. An update that sends a role's stored name unchanged (compared case-sensitively) is not checked against the reserved names, so a role whose name now matches keeps it and saves as before.
