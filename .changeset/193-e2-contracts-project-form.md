---
'@endora-commerce/contracts': minor
---

**The project form is declared** (`specs/193-admin-form-extensions/` WP-E2, FR-001, FR-013, FR-015, FR-080; D-300.64, D-300.66, D-300.67). Additive only.

- `PROJECT_FIELD_SET` (`project`, owner `projects`) declares the fields of the admin project write contract: `templateId`, `title`, `organizationIds`, `value`, `startOn`, `description`, `visibility` and `viewerIds`. Every field invites presentation kinds only (`label`, `help` and `position`; `placeholder` too on `templateId` and `title`; nothing on `viewerIds`, which is on no form). A Project's hook data carries ids, codes and field names, never a value, so no writer could project a value for a server-enforced rule to hold.
- `PROJECT_FORMS.create` (`project.create`, sections `details` and `visibility`).
- `CreateProjectBodySchema` and `UpdateProjectBodySchema` gain an optional `extensions` member (`EntityExtensionsInputSchema`): the slot fields' values, per module id. The admin routes hand it to `projects.project.create` and `projects.project.update` alone. `ProjectCommandPort.create` takes `Omit<CreateProjectBody, 'extensions'>`, so its input is unchanged and refuses the key; a port caller hands slot values as `options.extensions`, as before.
- `ProjectDetailSchema` gains an optional `extensions` (`ExtensionAttributesSchema`): what the requested modules serve on `?extensions=`. Absent when the request names none.
