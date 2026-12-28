---
'@endora-commerce/mod-newsletter': minor
---

The worker queues the steps of an automation again when their jobs were lost, for example after Redis lost its data (#3185). It looks every ten minutes, through the new `newsletter.automation.resume` queue. *Activate* leaves the queueing of the waiting subscribers to the same worker, so it no longer depends on how many there are, or on the queue being reachable. An update whose steps have no ids keeps the id of a step that only moved. A step more than seven days late is not sent: the run ends as `expired`, and the automation's page counts the runs by how they stand. A suppressed address gets no further step. *Activate* on a paused automation says beforehand how many subscribers get their next message at once.
