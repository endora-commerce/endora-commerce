---
"@endora-commerce/mod-newsletter": patch
---

The unsubscribe link of a newsletter e-mail ends the subscription also when it is opened in the browser of a customer who is signed in with an account that does not own the subscriber. Until now the shop confirmed the unsubscribe and the subscription went on. The confirmation link answered in the same case that it is no longer valid, and opens and clicks were not counted; both are put right too. An unsubscribe link of a subscriber that was deleted answers `ok: false` instead of a success, and the storefront's page says that it is no longer valid and points to the link in the latest e-mail.
