---
"@endora-commerce/mod-newsletter": patch
---

A campaign's open rate shows real opens. Until now every recipient counted as having opened the e-mail, also where sending had failed, so the rate was 100 % or more without a single open. An e-mail counts as opened when it was sent and then opened or clicked, also in campaigns sent before this release. The open rate and the click rate can no longer be above 100 %, and the time of the first open is stored.
