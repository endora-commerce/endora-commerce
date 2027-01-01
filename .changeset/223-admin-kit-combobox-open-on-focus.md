---
'@endora-commerce/admin-kit': minor
---

`Combobox` takes `openOnFocus` (default `true`, as before). With `false`, focusing the field does not open its list — for a field whose focus is given back to it after a choice or after a chip is removed, where a list opened by that focus would stand over the form (at 320 px it covers it) and take the first Escape. A click, typing and the arrow keys still open it. Every combobox that does not pass it behaves as before.
