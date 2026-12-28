---
"@endora-commerce/platform": minor
---

`request.responseMessage()` answers a sentence of a module's bundle for a successful response, in the language the response is answered in: by key and parameters, or by a refusal code. It answers `null` when there is no such sentence, never a key (#2143).
