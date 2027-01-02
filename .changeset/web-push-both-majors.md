---
'@endora-commerce/mod-pwa': patch
---

An instance upgraded from 0.117.0 no longer stops at `migrate` with `Named export 'sendNotification' not found` when its lockfile still holds `web-push` 3: the module loads and sends with version 3 and with version 4. The peer range stays `^4`.
