---
'@endora-commerce/mod-organizations': patch
---

**The member dialogs say a refused profile field at the field** (#2105). On the Organization page's *Add member* (create the account now) and *Edit member* dialogs, a `403 FIELD_WRITE_FORBIDDEN`, a `422 FIELD_RULE_VIOLATION` or a request validation failure whose `details[].path` names the e-mail, a name or the temporary password is now shown under that field, as on a declared form, and is cleared once the operator changes the field. The envelope's sentence is still shown at the bottom of the dialog. The routes and what they send are unchanged.

The module page now documents the remaining gap, next to the member profile route: the two dialogs are not a declared form, so they do not show the effective field rules on `customer_account.email`, `.firstName` and `.lastName`. A field with a `writePermission` the operator lacks stays editable, narrowed validation is not checked before saving, and presentation overrides (label, help, order, read-only) do not reach them. The server still enforces every rule on save. Showing the effective rules there is issue #2115.
