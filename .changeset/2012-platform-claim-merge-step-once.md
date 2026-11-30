---
'@endora-commerce/platform': patch
---

A record-merge step now runs once even when BullMQ redelivers a stalled merge job (issue #2012).
The merge runner claims a step only from `pending`, `failed` or `deferred`. It refuses a step that
another runner holds (`running`) and a step that is already `done`. The one exception is the
finalize residue sweep, which re-opens a `done` step explicitly. Before this fix, a redelivered job
could claim the same step again after the first runner committed, so the step's batches ran twice.

A step left `running` by a runner that died is recovered when its claim stalls. The claim's
`started_at` is renewed by every committed batch and every failed attempt. Once it is older than
10 minutes, which is twice the worker's lock duration, the next run claims the step again. The
15-minute catch-up sweep is what re-enqueues that run. A step that its runner stops because the merge left its state is released back to
`pending`. That happens when a sibling sent the merge to `needs_attention`, or when the merge was
cancelled. A resume therefore claims the step at once and completes the merge. A run whose claim
finds the step already `done` treats it as done and carries on to finalize. Nothing changes in the schema, and nothing
changes for merge hosts or participants.
