---
'@endora-commerce/mod-newsletter': minor
'@endora-commerce/contracts': patch
---

Under double opt-in, a public newsletter form always answers that a confirmation was sent. An address that unsubscribed is asked to confirm again and becomes active with the new link; before, it became active at once. An address that is subscribed keeps its status, tags and consents until the link is followed, which adds the tags of the sign-up and records each consent whose text has changed.

One address is sent at most five confirmation e-mails in 24 hours. A confirmation link belongs to one sign-up, so a link sent before an unsubscribe answers that it is no longer valid. The `newsletter_subscriber.confirm` action also runs for an active subscriber, with `previousStatus` equal to `status`.
