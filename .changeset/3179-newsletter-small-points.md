---
"@endora-commerce/mod-newsletter": patch
---

- While the platform's own consent is *Not yet reviewed*, its privacy policy link leads to the address set for the channel (`customer_accounts.consent_privacy_policy_url`); a channel without one gets the words without a link. A consent is recorded as it was shown.
- The page an unsubscribe link opens is in the language of the e-mail, when the subscriber's channel has it.
- The test of the sending provider answers `{ ok: false, reason: 'not_configured' }` when no usable e-mail credential is chosen, and the screen says so.
- The variable picker no longer offers *Web view URL*, which was never set.
