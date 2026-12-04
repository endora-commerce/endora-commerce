---
'@endora-commerce/cms-components': patch
---

**The showcase product card no longer has a corner of its own.** `.cmsc-pb-product-card--showcase` has no border and no background. It now also sets `border-radius: 0`. Before, its base 8 px corner with `overflow: hidden` clipped the image frame's top corners whatever `cardRadius` chose, and it rounded the ends of a `cardDivider: 'line'`. The corner now belongs to the image frame alone. The frame clips its own hover zoom and keeps its 8 px default, so an unset card looks the same, except that a line divider now has square ends.
