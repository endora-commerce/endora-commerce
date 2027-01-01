---
'@endora-commerce/page-builder-admin': minor
---

The page builder remembers for each administrator, on every device, whether its settings panel is open: one choice for screens of at least 1800 px and one for narrower ones. The choice each browser kept before is dropped, and its `localStorage` entry is removed when an editor opens.

An editor rendered without `AuthProvider` above it keeps working: the panel opens at its default and nothing is remembered. `PAGE_BUILDER_EDITOR_SETTINGS_STORAGE_KEY` is deprecated: nothing is stored under it any more.
