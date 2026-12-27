---
'@endora-commerce/mod-organizations': patch
---

The e-mail about a new organization has a button to the organization in the admin panel, with its full address (template variable `adminUrl`). It gave only the path, `/organizations/<id>`. While `ADMIN_BASE_URL` is not set, the e-mail has no link. The variable `linkPath` stays for texts you saved yourself.
