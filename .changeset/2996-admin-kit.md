---
"@endora-commerce/admin-kit": patch
---

While a confirmation dialog runs its action, keyboard focus stays on the button that was pressed instead of falling to the page. The buttons stay focusable and are announced as unavailable and busy; a second press, Cancel, Escape and a click outside the dialog do nothing until the action ends. When the action is refused, the dialog stays open with focus inside it, so the operator can retry or cancel from where they are. The busy look of the buttons does not change (#2996).
