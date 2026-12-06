---
"@endora-commerce/contracts": minor
---

The Project detail becomes a record-tab host: a module may add a whole tab to its strip
(`specs/197-universal-record-tabs/`, WP-8). Additive; nothing is renamed or removed.

- `AdminZoneNameSchema` and `RECORD_TAB_ZONE_NAMES` gain `project.detail.tabs`. Contribute to it
  with `recordTabComponent('project.detail.tabs', …)` from `@endora-commerce/admin-kit`.
- Its props in `AdminZonePropsMap` reuse `ProjectDetailZoneProps`: `projectId` and nothing else.
- `RECORD_TAB_HOSTS` gains `project.detail.tabs`: host `projects`, reserved ids `overview`,
  `stages`, `tasks`, `links`, `stage-history`, `notes`, `messages`, `attachments` and `history`;
  default tab `overview`; no save session. A contributed tab claiming one of them is not drawn,
  `tasks` included while the Tasks tab is not offered.
- `project.detail.after`'s doc comment no longer records an open owner question about Project tabs:
  spec 197 answers it with this member.
- `RecordTabZoneName` widens to include `project.detail.tabs`. Code that switches exhaustively over
  it gains a case.
