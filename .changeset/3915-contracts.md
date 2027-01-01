---
'@endora-commerce/contracts': minor
---

A module manifest may declare `erasurePorts: { uses, grants }` (issue #3915): the ports of other modules its erasure passes use, and the methods of its own ports that the passes of other modules may call, each under `reads` or `erases` (`erasurePortGrantSchema`, `ErasurePortGrant`). Optional; a manifest without it is unchanged.
