---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": minor
"@endora-commerce/mod-settings": patch
---

*Settings → Groups* lists the groups by the names the Settings page uses, and a rename of a module's group shows on both pages and stays after a restart (#3869). The operator's name is kept in the new column `setting_groups.custom_name`; `name` stays the declared one. The setting group answers of the admin API carry the name in force in `name` and, only while a module's group is renamed, the module's own name in the new optional field `declaredName`. An empty `name` in the update of a module's group gives the module's names back.
