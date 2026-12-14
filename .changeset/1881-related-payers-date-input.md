---
"@endora-commerce/mod-related-payers": patch
---

The Payers section's validity window (*Valid from* / *Valid to*, on the add-payer and new-payer
forms) is entered with the admin kit's `DateInput`: it shows and reads the dates in the admin UI
language instead of the browser's locale (`DD.MM.RRRR` for a Polish admin, `MM/DD/YYYY` for an
English one). A date that does not exist, or a *Valid to* before *Valid from*, is shown as an error
under the field and the form is not sent. The link is still sent as the start of the first day and
the end of the last one, in the operator's time zone.
