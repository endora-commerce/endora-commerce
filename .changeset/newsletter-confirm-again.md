---
'@endora-commerce/mod-newsletter': minor
'@endora-commerce/contracts': patch
---

Under double opt-in, the public newsletter sign-up answers `pending`: a confirmation was sent. An address that unsubscribed is asked to confirm and becomes active with the link. An address that is subscribed keeps its status, tags and consents until the link is followed, which adds the tags of the sign-up, records each consent whose text has changed and emits `newsletter.subscribed.v1`.

One address is sent at most five confirmation e-mails in 24 hours, not counting those of an operator's entries. An address that bounced or complained is sent none and keeps its status. A confirmation link belongs to one sign-up, so a link sent before an unsubscribe answers that it is no longer valid. The `newsletter_subscriber.confirm` action also runs for an active subscriber, with `previousStatus` equal to `status`.
