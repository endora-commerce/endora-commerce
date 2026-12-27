---
'@endora-commerce/mod-sales-channels': minor
---

Adding a product to a sales channel where another product has its URL key is refused, and the product's Channels tab asks for a key on that channel and then adds it. Deleting a channel is refused while the default channel cannot take some of its products; the page lists them with a field for a key each (`422 ENTITY_WOULD_HAVE_ZERO_CHANNELS`, `details.code` `default_channel_refuses`).
