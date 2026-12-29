---
'@endora-commerce/mod-organizations': minor
---

Organization role names are compared in one canonical form (issue #2733). A new custom role, or a rename, is refused with `409 ORGANIZATION_ROLE_NAME_TAKEN` when its name matches another custom role of the organization, or a predefined role's name in an enabled language, once full-width letters, ligatures and other compatibility characters are read as their plain letters, invisible formatting characters are dropped, runs of whitespace count as one space and case is ignored. Letters of different scripts stay different, and so do `ß` and `ss`. A name made only of invisible characters is refused with `400 VALIDATION_FAILED`, as an empty name is. The stored name is unchanged: as typed, trimmed.

- **Existing roles are kept, and none is renamed.** The upgrade rewrites `organization_roles.name_normalized` to the new form, in batches, and marks with the new column `name_collision_kept` every role whose form an older role of the same organization already has. Both roles go on working; saving one with its name unchanged keeps it, and renaming it clears the mark. A role whose name now matches a predefined role's is kept the same way. `name_normalized` becomes `text`.
- **An organization merge matches roles as before**, by the name with case and surrounding spaces ignored, so two roles that only look alike stay two roles with their own permissions. A copied role whose form the surviving organization already has is marked `name_collision_kept`.
