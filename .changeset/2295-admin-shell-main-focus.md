---
"@endora-commerce/admin-shell": patch
---

`AppShell`: PageDown, Space, End and the arrow keys scroll the page again when nothing is focused, and after navigating from the sidebar or the top bar the focus moves to the page's `<main>` (focusable by script only, `tabIndex={-1}`), so the keys scroll the new page and Tab continues into it. A page that focuses its own field and an open dialog keep their focus (issue #2295).
