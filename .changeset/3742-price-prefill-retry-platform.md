---
"@endora-commerce/platform": patch
---

The server's CORS configuration exposes `Retry-After`, so a browser client on another origin, such as the admin, can read the pause a `429` or a `503 MODULE_DISABLED` asks for (issue #3742). Before, the browser hid it, and a client that retried had to guess. The rate limit itself is unchanged.
