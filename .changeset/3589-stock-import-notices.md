---
'@endora-commerce/mod-inventory': minor
---

**Breaking.** A stock file tells what it changed, and code of yours that listens to `inventory.adjusted.v1` and sends messages has to leave out events with an `importId`. The low-stock e-mail per product of a single warehouse's file is gone, one per file takes its place, and the messages to waiting customers need a process that runs module workers.

- Both stock files, the one of *Import / Export* and the one of a single warehouse, send **one** low-stock e-mail for the whole file. Until now the first sent none, and the second sent one per product.
- The customers who wait for a product that a file brings back are told, once each. Until now the file of *Import / Export* told nobody. The messages are sent from the queue `inventory.stock-import-notices`, so the import does not wait for them; a deployment without a worker for module queues sends none until one runs.
- The transactional e-mail *Low stock after a stock synchronisation* (`low_stock_digest`) is now called *Low stock after a stock update*, and its default text names a stock file as well. An edited template keeps its text.
- `inventory.adjusted.v1` of a warehouse's file carries `importId`. A subscriber that sends messages per event leaves those out, as it does those with a `syncId`.
- New peer dependencies: `bullmq` `^6` and `ioredis` `^6`, the ranges the other modules with a queue have.
- A back-in-stock message that cannot be sent no longer keeps the other customers of that product from theirs, and each customer is marked as told right after their message.

Issue #3589.
