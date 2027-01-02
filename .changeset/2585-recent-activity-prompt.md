---
'@endora-commerce/mod-prompt-actions': minor
'@endora-commerce/mod-audit-logs': minor
---

The dashboard's **Recent activity** card titles a prompt action with its prompt again (issue #2585). The title is read from the module's own table, and only the administrator who submitted the prompt sees it; everybody else sees "prompt action", and so does everybody while the module is off. The prompt that an entry from before 0.116.0 still records is no longer shown from the audit log. `prompt_actions` now depends on `audit_logs`, which cannot be switched off.
