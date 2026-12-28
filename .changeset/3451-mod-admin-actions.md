---
"@endora-commerce/mod-admin-actions": minor
---

The command palette offers an action that lists several permission codes to an operator holding any one of them. A migration replaces the `module_actions.required_permission` column with `required_permissions`, a list, and keeps each stored code. An action whose stored codes cannot be read is hidden from every operator. Reverting the migration keeps only the first code of each list (#3451).
