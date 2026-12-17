---
"@endora-commerce/platform": patch
"@endora-commerce/mod-admin-notifications": patch
"@endora-commerce/mod-email": patch
---

The record merge's coverage now names three more references, each `kept`, so a merge leaves them as they are and reports them as declared:

- `@endora-commerce/platform`: `KERNEL_MERGE_PARTICIPATIONS` adds the command outbox's object column (`CommandOutboxEntry.objectId`, `objectType = 'organization'`) to the Organization logs, and a new Project entry keeps the audit log's and the outbox's object columns (`objectType = 'project'`).
- `@endora-commerce/mod-admin-notifications`: an admin notification whose subject is an Organization or a Project (`AdminNotification.subjectId`) stays on the merged-away record, which leads to the survivor.
- `@endora-commerce/mod-email`: a delivery record naming a Project (`EmailDelivery.documentId`, `documentType = 'project'`) stays as sent.

A `kept` participation writes nothing: no rows move during a merge.
