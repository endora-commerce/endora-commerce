---
"@endora-commerce/mod-projects": minor
---

The Project detail draws tabs other modules contribute to `project.detail.tabs`
(`specs/197-universal-record-tabs/`, WP-8). With no contribution the screen's tabs, their order
and their behaviour are unchanged.

- Contributed tabs sit before Change history, which stays last, ordered by weight, then module id,
  each with its label, count and `data-module="<module>"`. Their panels receive `projectId` and save
  their own data immediately, as the screen's own inline edits do.
- `?tab=<id>` selects a contributed tab on first paint, as it does the screen's own; the default
  tab stays the bare address. An id nobody may see now (module off on either axis, permission
  missing) opens Overview and leaves the address alone.
- Selecting a tab replaces the history entry and now keeps the navigation state as well as the
  other query parameters.
