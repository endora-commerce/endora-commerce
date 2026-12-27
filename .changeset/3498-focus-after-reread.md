---
'@endora-commerce/mod-returns': patch
'@endora-commerce/mod-customers': patch
'@endora-commerce/mod-catalog': patch
---

Keyboard focus is no longer lost when the page redraws late (issue #3498). After a return was rejected, a customer deleted, or a former spelling of a category's URL key switched off or on again, the page looked for its next control one moment after it had read the record again. When the page had not been drawn by then, focus fell to the start of the page. It now moves once the control is there.
