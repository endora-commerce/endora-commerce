---
"@endora-commerce/admin-shell": patch
---

`AppShell` wraps `<main>` in a `.b2b-main-scroller` and `<main>` is no longer a scroll container, so the sticky Save bar of a long editor stays in view while the form scrolls instead of scrolling away with the page (issue #2295).
