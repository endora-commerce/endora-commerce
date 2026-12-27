---
"@endora-commerce/mod-newsletter": patch
---

An automation no longer skips an e-mail when an error comes before it is sent (#3501). The step is tried again, by one worker at a time, and the subscriber moves on when the e-mail was sent or has failed for the last time. An e-mail given up is marked failed with the reason, and the log names it.
