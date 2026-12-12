---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-i18n": patch
"@endora-commerce/admin-kit": minor
---

The Scope picker on Settings → Translations lists the sales channels for a role holding only `translations:read` or `translations:write`. It used to read `GET /api/v1/admin/sales-channels`, which those roles are refused, so the picker showed a permission message and no channel could be chosen.

- `_i18n` serves `GET /api/v1/admin/i18n/translations/channels` behind `translations:read`: every sales channel, active and inactive, as its `id`, `code`, `name` and `active` flag, and no other channel setting. The Scope picker offers the active ones; the editor's title and the orphaned-override list name an inactive channel from the same list.
- `@endora-commerce/contracts` adds `TranslationScopeChannelSchema` and `ListTranslationScopeChannelsResponseSchema` for that reply.
- `SalesChannelPicker` takes an optional `loadChannels` prop: a screen that serves the channel list from its own route passes the loader, and the picker reads it once on mount instead of the sales-channels admin list. Without the prop it behaves as before.
