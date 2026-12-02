---
"@endora-commerce/contracts": patch
---

`CustomFieldInputSurface` is marked extensible: `@extensible unknown values: not a buyer surface.`
A release may add an input surface (0.114.0 added `organization.account`). A consumer that switches
over the surfaces keeps a default branch and treats a value it does not know as not a buyer surface.
Once a release has shipped the marker, adding a surface no longer counts as a breaking change of the
methods that return it (`specs/conventions/contract-surface.md` § *Closed sets a consumer reads*).
