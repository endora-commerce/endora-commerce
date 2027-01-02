---
"@endora-commerce/contracts": minor
---

`StockSettlementSchema` has a new optional field, `timeZone`: the shop's IANA time zone, in which an admin screen shows the settlement's `asOf`, `startedAt`, `finishedAt` and `digestSentAt` (#3964). A settlement spans every sales channel, so the zone is `sales_channels.time_zone` read for the system-default channel. It is optional, so an answer from a server without it still parses; a reader without it shows the moments in the browser's zone, as before.
