---
'@endora-commerce/contracts': minor
---

A module manifest may declare `erasurePorts: { uses, grants }` (issue #3915): the ports of other modules its erasure passes use, and its own ports that the passes of other modules may use. Optional; a manifest without it is unchanged.
