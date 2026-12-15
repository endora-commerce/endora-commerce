---
"@endora-commerce/mod-customers": patch
---

`POST /api/v1/me/customer/change-password` refuses a session an administrator opened on the
customer's behalf, as `POST /api/v1/me/password` does: `403 IMPERSONATION_NOT_PERMITTED` with the
sentence "Only the account holder can change this. It cannot be changed from a session opened on
their behalf." (also in Polish). The refusal comes before the current password is checked, so the
password stays as it was and no attempt is spent. The customer's own session changes the password
as before.
