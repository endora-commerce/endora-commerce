---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': patch
---

`GET /api/v1/admin/url-redirects/channels` names the rule behind each compile warning. Each entry of a channel's `warnings` is now `{ ruleId, code, sourceDisplay, languageCode }`: the rule's source as written and its language (`null` for a raw-path rule), read from the rule as it is stored now. Both new fields are `null` on a channel-level warning, which has no rule, and for a rule deleted since the compile. `urlRedirectChannelStatusSchema` in `@endora-commerce/contracts` gains the two fields; a reader of the old shape keeps working.
