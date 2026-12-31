---
'@endora-commerce/mod-crm': minor
---

The anonymisation of a customer account also removes texts from sales opportunities (#3914). On the opportunities of a personal organization whose accounts are all anonymised: notes and internal messages, the description, the names and descriptions of events, typed status reasons, and what follows the document number in an automatic title. On every opportunity: the reason the customer gave when declining an offer. Attached files, titles typed by hand, tags and custom fields stay. A daily pass does the same for accounts anonymised before the upgrade. `crm_opportunities` gains the column `personal_texts_erased_version`.
