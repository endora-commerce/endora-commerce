---
"@endora-commerce/contracts": minor
---

`PromotionCodePort.resolveByCode` answers `customerGroupId` beside `organizationId`: the customer group the promotion is meant for, `null` for everybody. The field is optional, so an implementation outside this repository compiles unchanged; one that leaves it out is not judged by the group (#3663).
