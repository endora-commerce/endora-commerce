---
"@endora-commerce/contracts": minor
---

`CustomerAuthPort` gains `logoutByCookie(sessionCookieValue)`, which ends the session the raw session cookie proves — its id and its token — and ends nothing for a value that resolves to no session. `CustomerAuthPort.logout(sessionId)` is deprecated: it ends a session by id alone. Replace `customerAuthPort.logout(sessionId)` with `customerAuthPort.logoutByCookie(sessionCookieValue)`, passing the cookie as the request carried it.
