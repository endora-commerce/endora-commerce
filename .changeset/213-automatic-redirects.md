---
'@endora-commerce/mod-url-redirects': minor
---

Automatic redirects. When a page from a source that tracks moves gets a new address — today a CMS page — `url_redirects` leaves an exact `308` `if_not_found` rule from the former address to the page, in every channel and language the page was served in, with the origin `automatic`.

- A change is picked up a few seconds after its event, through the new `url_redirects.reconcile` queue, and a pass every 15 minutes compares every tracked address with the one recorded in `url_redirect_known_addresses`, so a move made while a worker was stopped is still recorded. When `url_redirects` or the module owning a source is switched back on, the next pass records the current addresses first and leaves no rule for moves made while it was off.
- No rule is written when a manual rule holds the former address on the channel or for all channels, or when `url_redirects.automatic_enabled` is off for the channel. A manual rule without a language holds it too when its source is the same browser address: the former path where the language has no prefix on the channel, `/<prefix>` followed by the former path where it has one. A move that would take the channel past its rule limit is retried on every pass, and the channel status shows the warning `automatic_overflow` until it is recorded.
- Each page of up to 1 000 addresses is one `url_redirect.automatic.record` Command, with an audit entry when it writes a rule. A page that meets a file import holding the rules is tried again 30 seconds later.
- A new daily `url_redirects.maintenance` queue removes, as the `url_redirect.automatic.purge` Command, the automatic rules and recorded addresses of pages that no longer exist.
