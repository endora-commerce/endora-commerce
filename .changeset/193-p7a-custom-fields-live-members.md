---
'@endora-commerce/mod-custom-fields': patch
---

**The form layout detail judges family-member rows** (`specs/193-admin-form-extensions/` WP-P7a, D-300.86). `GET /api/v1/admin/custom-fields/forms/:formId` asks the form registry for the live members of the families its rows name, and passes them to the detail: a row on a member that no longer exists is `orphaned`, and a row placed next to one carries `position-fallback`. A form with no member row reads as before.
