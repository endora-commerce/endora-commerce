---
'@endora-commerce/contracts': patch
---

The `timeZone` of a row of the admin returns list is described as the zone every time of the row is shown in, `submittedAt` included, and no longer as present only beside `reimbursement`. The schema is unchanged: the field stays optional, and an older server still sends it only beside `reimbursement`.

Issue #905.
