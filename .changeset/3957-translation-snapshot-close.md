---
"@endora-commerce/mod-i18n": patch
---

The translation cache stops listening for other processes' changes when its process shuts down. A change that arrived during the shutdown ended in an unhandled error, because the event bus was already gone (#3957).
