---
'@endora-commerce/mod-url-redirects': minor
'@endora-commerce/contracts': patch
---

The URL redirects rule list shows an entity target by its address, and no longer passes the address off as the entity's name.

- A row of `GET /api/v1/admin/url-redirects/rules` with an entity target carries `resolvedTarget`, `[{ languageCode, location }]`: the entity's current storefront address on the rule's channel (an all-channels rule: the list's channel, else the system-default one), from its owner's address source, for the rule's language or, for a raw-path rule, each language the entity has an address in, under the language's prefix; `location` is `null` where the entity has no address there. Rows whose entity the administrator may not see carry it too; read-only former-key rows as well. `GET /rules/:id` answers an entity rule's address the same way, where it answered `null` before.
- `targetLabel` is no longer the entity's address. It is meant to be the entity's name, which the address sources do not supply, so it is absent on every row for now.
- `@endora-commerce/contracts`: the doc comments of `urlRedirectRuleSchema.resolvedTarget` and `targetLabel` say so; no shape changes.
