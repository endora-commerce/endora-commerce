---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
---

A redirect loop that forms without a save, for example when a product moves to another address, now costs one redirect instead of every redirect in it. The compile leaves out one rule and keeps the others in force: a rule at the address of a live page first, so the page is shown to everyone who may see it, then a rule that only applies to signed-in buyers, then an automatic rule before one an operator wrote, then a single address before a pattern and a pattern before a prefix, then the rule changed last. It also finds loops it missed before: through captures (`$1`), a kept rest, absolute addresses of the channel's own host and any of its languages.

The rule list and the channel status name the redirects a dropped rule loops with. The admin API carries them as the optional `loopWith` on a rule and on a channel warning.
