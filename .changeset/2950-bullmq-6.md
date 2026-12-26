---
'@endora-commerce/platform': minor
'@endora-commerce/cli': minor
'@endora-commerce/mod-assets-library': minor
'@endora-commerce/mod-carts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-crm': minor
'@endora-commerce/mod-customer-notifications': minor
'@endora-commerce/mod-customers': minor
'@endora-commerce/mod-forms': minor
'@endora-commerce/mod-google-analytics': minor
'@endora-commerce/mod-google-tag-manager': minor
'@endora-commerce/mod-newsletter': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-organizations': minor
'@endora-commerce/mod-price-lists': minor
'@endora-commerce/mod-product-feeds': minor
'@endora-commerce/mod-product-reviews': minor
'@endora-commerce/mod-product-visibility-rules': minor
'@endora-commerce/mod-projects': minor
'@endora-commerce/mod-pwa': minor
'@endora-commerce/mod-quote-requests': minor
'@endora-commerce/mod-related-payers': minor
'@endora-commerce/mod-returns': minor
'@endora-commerce/mod-search': minor
'@endora-commerce/mod-seo': minor
'@endora-commerce/mod-tasks': minor
'@endora-commerce/mod-url-redirects': minor
'@endora-commerce/mod-webhooks': minor
---

**Breaking.** The platform runs on BullMQ 6 (6.9.2). `@endora-commerce/platform` depends on `bullmq` `^6.9.2`, and the `bullmq` peer range of every module package that runs a queue moves from `^5` to `^6`, so an application that installs one of these packages must resolve `bullmq` 6. `ioredis` stays at 5: the platform still depends on `^5.10.1`, the modules' peer range is still `^5`, and BullMQ 6 uses that same `ioredis` 5.

An overlay module that uses BullMQ itself changes three things:

- its own `bullmq` range, to `^6`, so it shares the platform's copy;
- `await worker.resume()`: `Worker#resume()` now returns a Promise (it restarts the stalled-job check before it settles). A worker registered through `ctx.worker` needs nothing: when a module comes back on, the platform now waits for each of its workers to resume, and a resume that rejects is logged rather than left unhandled, as a pause already was;
- the legacy repeat API is gone: `queue.add(name, data, { repeat })`, `addBulk` with `repeat`, `getRepeatableJobs()`, `removeRepeatable()`, `removeRepeatableByKey()` and the `Repeat` class. Use job schedulers instead: `queue.upsertJobScheduler(id, { pattern, tz } | { every }, { name, data, opts })`, `queue.getJobSchedulers()` and `queue.removeJobScheduler(id)`. `repeat.utc: true` becomes `tz: 'UTC'`. Every core module already schedules this way, so nothing changes for them.

`@endora-commerce/cli`'s command-coverage check no longer lists `removeRepeatable` and `removeRepeatableByKey` among the queue writes it recognises, because BullMQ 6 has neither.
