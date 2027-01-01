---
"@endora-commerce/contracts": minor
---

`StockSettlementSchema` has a new required field, `timeZone`: the shop's IANA time zone, in which an admin screen shows the settlement's `asOf`, `startedAt`, `finishedAt` and `digestSentAt` (#3964). A settlement spans every sales channel, so the zone is `sales_channels.time_zone` read for the system-default channel. Code that only parses a response is not affected. Code that builds a `StockSettlement` by hand, such as a test double, no longer compiles until it sets the field.
