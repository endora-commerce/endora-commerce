---
"@endora-commerce/platform": minor
---

`defineModuleWorker` (`ctx.worker`) accepts `logJobData?: boolean` beside `logger`. With `false`, the `queue job active` and `queue job failed` log lines leave out the job's `data` and name the job by id and name only; the default, `true`, keeps today's lines. For a queue whose jobs carry a personal detail such as an e-mail address.
