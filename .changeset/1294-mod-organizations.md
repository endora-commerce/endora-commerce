---
"@endora-commerce/mod-organizations": minor
---

An administrator with `customers:manage` can add, edit and remove an organization's delivery and billing addresses and choose the default ones, in the **Addresses** section of the organization's **Overview** tab or through `POST`, `PATCH` and `DELETE /api/v1/admin/organizations/:id/addresses`. Personal organizations are included. Buyers can remove a phone number with `phone: null` (#1294).
