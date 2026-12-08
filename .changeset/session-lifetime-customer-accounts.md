---
"@endora-commerce/mod-customer-accounts": minor
---

`customerAuthPort.logoutByCookie(sessionCookieValue)` is implemented: it resolves the cookie through `authSessionPort.loadSession` and ends that session only. `logout(sessionId)` still answers as before, and is deprecated.
