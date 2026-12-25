---
'@endora-commerce/mod-settings': patch
---

The Settings screen asks before a staged change is lost: a link to another screen, the browser's Back or Forward, a navigation from the command palette, or a reload now opens the admin's unsaved-changes dialog with Stay here, Discard changes and Save and continue. Save and continue leaves only once every change was saved; a refused save keeps the operator on the screen with the change. Switching "Editing for" with a staged change asks once, in the same dialog, instead of in the browser's own confirmation.
