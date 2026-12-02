---
'@endora-commerce/mod-catalog': minor
---

**Attribute values are held to a deployment's field rules** (`specs/193-admin-form-extensions/` WP-P7b, T113, T113a; D-300.35, D-300.50, D-300.88, D-300.92).

- `product.update` and the bulk edit's `product.bulk_update.item` fill `ProductUpdateHookData.changedAttributeKeys`, and list the attribute family in the writes they register. `changedAttributeKeys` compares values canonically, so a language map re-sent with its keys in another order is no change. A tightened attribute is held only on a write that changes it: a stored value that breaks a later rule stays, and the product stays editable in every other field and attribute. A changed attribute is held in all its languages, because the attribute is one key.
- Every projection of the product field set returns a language-scoped attribute (`{ "<lang>": value }`, a multiselect's `{ "<lang>": [..] }` included) as one list of its non-empty values, so a length cap or a pattern is held on each language's value, and an attribute blank in every language has no value. A cap or a pattern binds text values only: a number, yes/no or date attribute is never held to one. A product whose attribute set lacks the attribute holds no value for it, so its create, its API-key upsert and its duplicate are never refused by the attribute's rule.
- A refused write answers `422 FIELD_RULE_VIOLATION` at `attributeValues.<code>`. The product editor shows it on that attribute's field, with the server's sentence, and keeps the change. The same holds for a refusal at any other field the editor shows, such as `name`, which was a message above the form until now; a refusal at a field the editor does not show stays one.
- `catalogAttributeValueKeyPort.renameValueKey` is unchanged: it re-keys stored values outside the Command Bus, and no rule refuses it (D-300.50).
