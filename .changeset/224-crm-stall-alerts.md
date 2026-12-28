---
"@endora-commerce/mod-crm": minor
---

Stalled opportunities (#381). An open CRM status can carry an idle threshold (*Alert threshold*, in days, a day being 24 hours from entering the status) and a win probability. An opportunity that stays in a status longer than its threshold is marked *Stalled* on the list, the board and its own screen, and an opportunity whose expected close date has passed is marked *Overdue*; both can be filtered on, and each board column counts its stalled opportunities. A new screen, *Stalled opportunities* (`/crm/opportunities/stalled`), is reachable from the command palette.

A job every 15 minutes records each stay that passes its threshold once and tells the assignee in the notification bell — or, when nobody usable is assigned, the organization's default representative, with a sentence saying so. Stays already over the threshold when it was set, and those found more than 24 hours late, are recorded without a notification; more than five at once for one person become one summary entry. No e-mail is sent.

The opportunity list's and board's date filters now count days in the reporting time zone (unchanged under the default `UTC`).
