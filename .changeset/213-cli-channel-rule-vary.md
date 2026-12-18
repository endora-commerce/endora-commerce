---
'@endora-commerce/cli': patch
---

The channel-resolution rule no longer reports `X-Sales-Channel` named as the value of a `Vary` header a response sets (`reply.header('Vary', 'X-Sales-Channel')` or `.setHeader('Vary', …)`): that tells caches the response differs per channel and reads nothing. The name as the value of any other header, as a header name, or anywhere else is reported as before.
