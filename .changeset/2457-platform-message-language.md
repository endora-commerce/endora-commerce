---
"@endora-commerce/platform": minor
---

`@endora-commerce/platform/kernel` exports `messageLanguageOf(tag)`, the language a message composed
outside a request is worded in: the tag's primary language when it is an enabled translation
language, English otherwise. It reads the enabled set on every call, so a deactivated language's
overrides are never applied.
