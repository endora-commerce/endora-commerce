---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-organizations": minor
---

`OrganizationDetailsPort.searchByName` accepts `liveOnly` in its options: deleted and merged Organizations are left out before `limit` counts. Without it the method answers what it did before (#3112).
