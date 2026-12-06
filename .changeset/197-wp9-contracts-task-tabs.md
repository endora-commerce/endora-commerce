---
"@endora-commerce/contracts": minor
---

The Task detail becomes a record-tab host: a module may add a whole tab to its strip
(`specs/197-universal-record-tabs/`, WP-9). Additive; nothing is renamed or removed.

- `AdminZoneNameSchema` and `RECORD_TAB_ZONE_NAMES` gain `task.detail.tabs`. Contribute to it with
  `recordTabComponent('task.detail.tabs', …)` from `@endora-commerce/admin-kit`.
- Its props in `AdminZonePropsMap` reuse `TaskDetailZoneProps`: `taskId` and nothing else.
- `RECORD_TAB_HOSTS` gains `task.detail.tabs`: host `tasks`, reserved ids `comments`,
  `attachments` and `history`; default tab `comments`; no save session. A contributed tab claiming
  one of them is not drawn.
- `RecordTabZoneName` widens to include `task.detail.tabs`. Code that switches exhaustively over it
  gains a case.
