---
"@endora-commerce/mod-transactional-emails": patch
---

An order summary table in a transactional e-mail takes its column headers from the `core` bundle. They are in the message's language when that language is enabled, and use the wording of the message's sales channel. This applies to sent messages and to the server preview. A header the bundle does not carry, and a bundle that cannot be read, keep the built-in English or Polish header. With no translator wired, messages render as before. `renderTransactionalEmail` accepts an optional `orderLabels`.
