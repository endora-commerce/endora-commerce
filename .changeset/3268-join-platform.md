---
'@endora-commerce/platform': minor
---

The owner of an entity type can refuse single entities that would join a sales channel: a module registers a check on `salesChannelMembershipAdmissionChecks` from a boot hook. `salesChannelMembershipPort` leaves a refused entity off and lists it in `admissionRefusals`, refuses the call with `onAdmissionRefused: 'refuse'`, and has a new method `admissionRefusals` that asks without writing. A move to the default channel is refused with `409` when that channel does not accept the entity.
