---
'@endora-commerce/mod-crm': minor
---

The anonymisation of a customer account also removes texts from sales opportunities (#3914). On the opportunities of a personal organization whose accounts are all anonymised: notes and internal messages, the description, the names and descriptions of events, typed status reasons, and what follows the document number in an automatic title. On every opportunity: the reason the customer gave when declining an offer. Event names go from the reminders the bell keeps as well. Texts written after the anonymisation, attached files, titles typed by hand, tags and custom fields stay. A daily pass does the same for accounts anonymised before the upgrade. `crm_opportunities` gains the columns `personal_texts_erased_version` and `personal_texts_in_bell`.

An event that changed since its dialog was opened is no longer overwritten: the dialog sends `expectedUpdatedAt`, and `PATCH /api/v1/admin/crm/opportunities/{id}/events/{eventId}` answers `409 VERSION_CONFLICT`. The field is optional; without it nothing is checked.
