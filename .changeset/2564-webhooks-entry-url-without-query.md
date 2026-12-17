---
"@endora-commerce/mod-webhooks": patch
---

The `webhook.create` audit-log entry records the webhook's target URL without its query string and fragment: scheme, host, port and path only. A URL with neither is recorded unchanged. The webhook still stores the full URL, query string included, and deliveries are still sent to it. `webhook.update` and `webhook.delete` record no URL, as before. Entries recorded before the upgrade keep the URL they were written with.
