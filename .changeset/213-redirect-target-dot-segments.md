---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': patch
---

A redirect target whose path has a `.` or `..` segment is no longer sent or saved.

- **Matcher.** `validateTarget` and `httpsTargetHost` refuse a path target with a `.` or `..` segment, written plainly or percent-encoded (`%2e`, `%2E`), and an `https://` target whose path has such a segment or starts with `//`. A browser resolves such a segment against the address the visitor asked for, so `/..//example.com/x` would lead to another site. `pathHasDotSegment(target)` is exported beside them. `/a/..b`, and dots in the query or fragment, are unaffected.
- **Saving a rule.** Such a target is refused with `URL_REDIRECT_TARGET_INVALID` and `details.reason: 'dot_segment'`; an `https://` target whose path starts with `//` with `URL_REDIRECT_TARGET_OFFSITE`. A rule saved earlier with such a target is left out of the compiled map and does not answer.
- **Reference storefront.** The middleware gives no rule answer when a location, resolved against the request's URL, is a path starting with `//` on the request's origin; the request goes on as if no rule matched. A permanent rule answer carries `Vary: X-Sales-Channel`. A rule answer to an address the language redirect would first send to a language chosen by `Accept-Language` or the language cookie carries `Vary: Accept-Language, Cookie` and `Cache-Control: private, no-store` when the channel's map holds a language rule. The lazy helper refuses the same locations. Upgrading a storefront built from the reference: take `middleware.ts` and `lib/redirects/lazy-resolve.ts`.
