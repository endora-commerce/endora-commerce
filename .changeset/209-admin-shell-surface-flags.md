---
"@endora-commerce/admin-shell": patch
---

A module's sidebar entry declaring `whenSetting` is shown only while the session's surface flag
has the value it asks for (`specs/209-quote-led-crm/` R-11); a flag the session does not know
reads as its declared default, `false`. Entries without one are unchanged.
