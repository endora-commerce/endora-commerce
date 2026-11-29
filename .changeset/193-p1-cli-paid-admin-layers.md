---
'@endora-commerce/cli': patch
---

`endora check`'s estate lists `check-paid-admin-layers` (`specs/193-admin-form-extensions/` FR-126) as `repository-only`: it builds the paid PIM modules' admin layers against this repository's own built packages, which a module package has none of. `endora check` in a package runs nothing new.
