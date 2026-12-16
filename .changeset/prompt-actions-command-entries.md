---
"@endora-commerce/mod-prompt-actions": patch
"@endora-commerce/mod-audit-logs": patch
---

The prompt assistant's audit-log entries are written by the Command Bus together with the change
they record, on the same transaction.

- `prompt_action.execute` records the status, the names of the changed fields, the number of
  operations, the tool ids, the provider and the model, and the bulk operation's id when the work
  was handed to a bulk run. It no longer records the prompt, an operation's params or preview
  headline.
- A bulk run's completion is recorded once as the new action `prompt_action.complete`
  (status, changed fields, bulk operation id, number of operations), not as a second
  `prompt_action.execute` entry. The completing poll claims the request with a conditional update,
  so two polls arriving together record it once. Recent activity lists the new action.
- `prompt_action.refused` records the status, the phase and the names of the changed fields, never
  the refusal message, and now carries the admin user's IP address and user agent.
- On the dashboard's Recent activity card a new prompt assistant entry is titled "prompt action",
  since the entry no longer carries the prompt. Entries recorded before keep their title.

The LLM call, the plan execution and the confirmation claim run before these writes, outside any
transaction. An expired plan and a failed execution are recorded on the request only, as before.
`PROMPT_ACTIONS_AUDIT_KEYS` lists every key the module's entries may hold.
