---
'@endora-commerce/mod-custom-fields': patch
---

The definition editor's option rows no longer lose an operator action that lands between a row being rendered and React running its first effects (a fast click or key press right after the editor appears, or a busy page):

- Pressing *Remove* on an option always moves focus to *Keep*. Before, that early press left focus on the page body.
- Text typed into an option's label input is kept and saved. Before, the row put the stored label back over it, so the edit was lost without a save.
