---
'@endora-commerce/platform': minor
---

**Breaking.** `salesChannelMembershipPort.addToChannel` can leave a product off a sales channel: it answers `{ changed: false, admissionRefusals: [...] }` when another product of that channel has its URL key. `changed: false` alone still means that the product was a member already, so a module or connector that adds products to channels has to read `admissionRefusals`, or pass `onAdmissionRefused: 'refuse'` to get `409 URL_KEY_TAKEN` instead. `addManyToChannel` and `copyMemberships` answer the same field. `replaceChannelsForEntity` can now throw `409 URL_KEY_TAKEN`, and then changes nothing.

The owner of an entity type can refuse single entities that would join a sales channel: a module registers a check on `salesChannelMembershipAdmissionChecks` from a boot hook. `salesChannelMembershipPort` has a new method `admissionRefusals` that asks without writing, and `listChannelsForEntity` takes `{ em }` to read in the caller's transaction. A move to the default channel is refused with `409` when that channel does not accept the entity.
