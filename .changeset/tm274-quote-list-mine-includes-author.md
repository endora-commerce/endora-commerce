---
'@endora-commerce/mod-quote-requests': patch
---

The admin quote request list's *My organizations* scope (`assignmentScope=mine`) also returns the quotes the administrator raised themselves, or is assigned to, for an organization assigned to somebody else. They used to be missing from that administrator's default list. The scope still only narrows: a quote outside the administrator's reach stays out.
