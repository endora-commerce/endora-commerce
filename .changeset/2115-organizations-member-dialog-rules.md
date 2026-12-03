---
'@endora-commerce/mod-organizations': minor
---

**The organization member dialogs show the server-enforced `customer_account` rules** (issue #2115, D-300.90). Through the admin kit's `useEffectiveFieldRules('customer_account')`, the edit dialog and the add dialog's create way make `email`, `firstName` or `lastName` read-only when the deployment guards it with a `writePermission` the operator does not hold. They also check a narrowed validation, or a `requiredWhen` over those three keys, before saving, with the same sentences the server's refusal uses. A create whose required field is read-only is blocked, and the refusal is shown under that field. The invitation writes no account and is unaffected. With no rule served, both dialogs behave as before. Presentation kinds that a deployment sets on forms do not apply to these dialogs.

Switching the add dialog from creating an account to sending an invitation and back no longer shows stale server refusals on the names and the password (issue #2116 review).
