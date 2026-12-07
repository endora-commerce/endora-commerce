---
"@endora-commerce/cli": patch
---

`endora check`'s estate lists `check:action-pins` as `repository-only`: it holds this repository's own GitHub workflows and composite actions to actions pinned to a commit with their release beside them, and a module package ships no workflow. `endora check` in a package runs nothing new.
