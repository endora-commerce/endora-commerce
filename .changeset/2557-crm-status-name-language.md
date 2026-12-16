---
"@endora-commerce/mod-crm": patch
---

An Opportunity status is named in the order used for other operator-entered names, for every enabled language: the name in the reader's language, then a name stored for the same primary language (`de-DE` for `de`), then the status's default name, then its English name, and the status code only when none of them is set. Before, a language without its own name went straight to the default name, then the code. This applies on the Opportunities screens, the board and in `OpportunityReadPort.statusName`, which other modules use to name a linked Opportunity's status.
