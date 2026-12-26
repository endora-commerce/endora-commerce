---
'@endora-commerce/mod-organizations': patch
'@endora-commerce/mod-customers': patch
'@endora-commerce/mod-newsletter': patch
---

Links and tokens are not kept in the delivery log: the invitation e-mail no longer passes its link as metadata, and the password-reset and newsletter confirmation e-mails are named by a digest.
