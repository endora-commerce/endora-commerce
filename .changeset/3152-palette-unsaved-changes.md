---
'@endora-commerce/admin-kit': minor
'@endora-commerce/admin-shell': patch
---

Choosing another screen in the command palette, or opening a notification, now asks the same question about unsaved changes as a link does, instead of leaving the screen and losing the input. `confirmLeaveScreen(action)` from `@endora-commerce/admin-kit/lib` runs a navigation made from code outside the current screen once every screen holding unsaved changes has let it go; with nothing unsaved it runs at once. A link is still asked about once, and a screen that navigates itself after a successful save is not asked.
