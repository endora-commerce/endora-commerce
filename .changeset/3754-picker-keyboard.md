---
"@endora-commerce/admin-kit": patch
"@endora-commerce/mod-i18n": patch
"@endora-commerce/mod-pwa": patch
---

Escape closes a `MultiSelect` and the value list of a push message's audience, and the focus returns to the button that opened them, as it now does after Apply and Cancel. A rule condition with several values reads "2 chosen" instead of "Any value (2)". A `MultiSelect` list stays within a narrow screen, and a failed search no longer says that there are no options as well. `MultiSelect` takes an optional `selectedSummary` (#3754).
