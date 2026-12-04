---
"@endora-commerce/admin-kit": patch
---

`theme.css`: at 1024 px and wider the admin layout is now exactly one viewport tall and the new `.b2b-main-scroller` is what scrolls, so `StickyFormActions desktop="sticky"` stays at the bottom of the screen while a long form scrolls, and `lg:sticky top-0` page bars stay under the top bar (issue #2295). Phones and print keep scrolling the document.
