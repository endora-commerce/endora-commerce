---
'@endora-commerce/mod-organizations': minor
---

**The member profile edit carries `extensions`** (`specs/193-admin-form-extensions/` WP-E3, FR-013). `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId` accepts `extensions`, per module id, and hands it to `customer_account.update_profile` unchanged. A key no present hook module claims is answered `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. Without `extensions` the route behaves as before.

**The member create carries `extensions` too** (D-300.57 as amended, T139). `POST /api/v1/admin/organizations/:id/members` runs `customer_account.create`, a writer of the `customer_account` field set, and now accepts `extensions`, per module id, handed to that Command unchanged. A key no present hook module claims is answered `422 COMMAND_EXTENSION_UNCLAIMED` and nobody is created. Without `extensions` the route behaves as before.
