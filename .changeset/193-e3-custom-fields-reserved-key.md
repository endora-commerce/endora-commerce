---
'@endora-commerce/mod-custom-fields': minor
---

**A new customer field cannot be keyed `extensions`** (`specs/193-admin-form-extensions/` D-300.56, T126). The customer page sends the fields modules add to it under `extensions`, beside its flat custom-field bag (`PATCH /api/v1/admin/customers/:id/custom-fields`), so the key would be ambiguous there.

- Creating a **Customer** definition keyed `extensions` is refused with `422 CUSTOM_FIELD_KEY_RESERVED` (`details.key`, `details.entityType`), before anything is read or written. The definition form says so before it sends anything. Both sentences are in `en` and `pl`.
- Only the create, and only the customer entity: other record types, the `apply*` seam host-managed types are written through, the connector's key rename and the shared key grammar are unchanged. A stored customer field keyed `extensions` is not refused or migrated, and keeps working.

**Breaking change** for a deployment that creates a customer field keyed `extensions`: the create is now refused. **Upgrade note:** to use slots on the customer page, retire a customer field keyed `extensions`. Copy its values into a new field under another key if you need them, then delete it; a field's key cannot be changed after it is created. See *Upgrading an instance → A customer field keyed `extensions`*.
