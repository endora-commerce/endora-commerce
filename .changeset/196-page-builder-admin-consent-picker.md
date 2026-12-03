---
'@endora-commerce/page-builder-admin': minor
---

**Consent pickers for `newsletter.Signup`** (`specs/196-newsletter-consents/`). New exports: `NewsletterConsentCodeControl` and `createNewsletterConsentCodeField` pick a consent definition by code from `GET /api/v1/admin/newsletter/consents` (type and inactive markers; a text box without `newsletter:read`); `NewsletterRequiredConsentsNotice` and `createNewsletterRequiredConsentsNoticeField` name the active required definitions a block does not select (they are shown anyway); `NewsletterLegacyConsentLabelNotice` and `NewsletterLegacyConsentLabelPuckControl` show a block's former consent label read-only with an optional `onCreate(text)` action that turns it into a definition.
