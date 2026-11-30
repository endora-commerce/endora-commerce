---
'@endora-commerce/mod-catalog': minor
---

**The product editor's *Content* section renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P2, T062 – T064, T110, T111; FR-121, FR-122, D-300.35, D-300.37).

- The manifest lists `adminForms: [PRODUCT_FORMS.edit]`.
- The *Details* tab's *Content* section (name, URL key, description) is laid out by the admin kit's `DeclaredFormSection`, so a deployment's or an operator's overrides apply to it at Global, Channel and Channel × language alike: a relabelled, explained, moved, hidden or read-only field, and a module's slot field at its anchor. Each field is still the editor's own scoped field — scope, inheritance and the one Save are unchanged — and with no override and no slot the section is unchanged. The other sections adopt in later releases and accept no override until then.
- **`product.editor.field.after` is unchanged.** It still renders after the name and the description, inside each field's notes, under the same zone name and with the same props (`productId`, `fieldPath`, `scope`, `languageCodes: null`, `saveSession`), whatever override applies. A contributor needs no change.
- **Three more writes are held to the product field rules**, as rule-check-only writers (they are not hookable, and no module hook sees them): `product.duplicate` — a create at every scope it copies, so a copied Channel or Channel × language override and the URL key the duplicate derives are held to a tightened rule at their own scope; `product.scoped_values.copy_to_channels`, at each target scope; and `product.url_keys.update` (`PUT …/url-keys`, the URL-key import and the connector port), at each scope it writes a key. A write refused by a rule answers `422 FIELD_RULE_VIOLATION` and rolls back. A duplicate never meets a `writePermission`: the values it copies and the key it derives are not the actor's choice.
- Product slot fields are written on `product.create` and `product.update` (FR-127). The editor's scoped save does not carry them yet, so a slot field shown in the *Content* section is not saved by the editor's Save.
