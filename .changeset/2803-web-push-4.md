---
'@endora-commerce/mod-pwa': minor
---

**Breaking for an application that installs this package.** `@endora-commerce/mod-pwa` runs on `web-push` 4 (4.0.0): its `web-push` peer range moves from `^3` to `^4`, so the application must resolve `web-push` 4, as the reference backend now does (`^4.0.0`). `web-push` 4 is an ES module only, with named exports and no default export; the module now imports `sendNotification` and `generateVAPIDKeys` by name. An overlay that imports `web-push` itself must do the same — `import webpush from 'web-push'` stops the process at start-up under `web-push` 4 — and keeps `@types/web-push` `^3.6.4` for its types, because `web-push` 4 ships none and its API is unchanged.

Nothing changes for a shop or an operator. Push notifications are delivered exactly as before: the same VAPID-signed request, `aes128gcm` encoding, a time-to-live of four weeks and `normal` urgency. VAPID keys already stored for a sales channel keep working, and so do existing browser subscriptions; "Generate VAPID keys" in the admin produces keys of the same format. A subscription the push service reports as gone (404 or 410) is still removed, and a 429 or 5xx answer is still retried.
