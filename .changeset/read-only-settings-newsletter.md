---
'@endora-commerce/mod-settings': patch
'@endora-commerce/mod-newsletter': patch
---

The Settings and newsletter screens no longer offer a read-only admin role controls the server
refuses (issue #3238).

- Settings: without `settings:write` the Settings tab says once that the settings can be viewed and
  not changed, and every row is locked, even where the role holds the owning module's write code.
  Nothing is staged, so no save bar appears and leaving asks nothing. A locked text field is
  read-only rather than disabled, so it stays focusable and readable. A locked image or asset
  setting offers no upload, picker or remove, and a file dropped on it is not uploaded. The Groups
  tab offers no New group, rename or delete.
- Newsletter: without `newsletter:write` a campaign and an automation open with a read-only notice
  and a read-only e-mail canvas, so the editor is never counted as changed and leaving asks
  nothing. A saved campaign links to its statistics on `newsletter:read`. The e-mail blocks list
  offers View, which opens a block read-only, in place of Edit and Delete.
