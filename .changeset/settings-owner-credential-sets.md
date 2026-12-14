---
"@endora-commerce/mod-organizations": minor
"@endora-commerce/mod-prompt-actions": minor
---

Two credential settings declare their owning module's permissions, so the generic Settings routes (`GET /api/v1/admin/settings`, `GET …/:code`, `PUT …/:code/value`, `DELETE …/:code/values`) ask for them on top of `settings:read` / `settings:write`:

- `organizations.registration.gus_credentials`: see `customers:read`, change `customers:manage`.
- `prompt_actions.llm_credentials`: see and change `prompt_actions:configure`, a new permission code (*Configure the prompt assistant*), labelled in English and Polish. It does not let a role use the assistant; that stays `prompt_actions:use`.

A role that holds only `settings:read` or `settings:write` no longer sees these two settings on the Settings screen, and the generic routes answer it `403 FORBIDDEN`; a role that may see a setting but not change it sees it read-only. Neither setting has a screen of its own, so that is the intended change. Grant the codes above to the roles that should keep choosing these credentials; see the 0.116.0 upgrade notes.
