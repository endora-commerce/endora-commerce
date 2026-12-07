---
"@endora-commerce/cms-components": patch
---

A `cms.Map` marker's popup shows its label as plain text whether or not the marker has a link: `markerPopup` now always returns a DOM element (`<span>` or `<a>`) whose text is the label, so a label holding markup is shown as typed.
