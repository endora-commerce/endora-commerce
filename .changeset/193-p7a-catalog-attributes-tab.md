---
'@endora-commerce/mod-catalog': patch
---

**The Attributes tab renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P7a, FR-123, D-300.82 to D-300.89). With no override the tab is unchanged.

- The attribute family `attributeValues.*` renders the attribute grid. Its label and help, when set, are a heading and a description above the grid. Each attribute takes its served label and help, and a position before or after another attribute; without one it keeps the attribute set's order. Each attribute keeps its `product.editor.field.after` mount with the same props.
- An override of an attribute the product does not carry changes nothing. When the attribute no longer exists (`GET /api/v1/admin/catalog/attributes/:code` answers `404`, asked once per editor session), the tab's form-layout notice names its code, and names an attribute kept in its place because the one it was placed next to no longer exists. A failed lookup says nothing.
- The family moved to another tab stays on Attributes, and the notice says so.
- `ctx.fieldSets` registers the family's live members (`familyMembers`), read through the attribute read model, for the operator screen's detail.
- New strings, in `en` and `pl`: `productEditor.formLayout.membersIgnored`, `productEditor.formLayout.memberMissing` and `productEditor.formLayout.memberAnchorMissing`.
