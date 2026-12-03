---
'@endora-commerce/mod-cms': patch
---

**The Page Builder's `newsletter.Signup` settings pick consents** (`specs/196-newsletter-consents/`): a consent's code is chosen from the newsletter's consent definitions, a notice after the consents names the required ones the block does not select, and a block's former consent label is shown read-only with **Create a consent from this text**, which opens the newsletter's Consents editor prefilled with it. The editor's canvas previews the consents through the newsletter's public consent read (`fetchAdminNewsletterConsents`). `cms` still reaches the newsletter only over HTTP and the admin's routes.
