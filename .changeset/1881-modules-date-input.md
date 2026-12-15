---
"@endora-commerce/admin-kit": patch
"@endora-commerce/mod-crm": patch
"@endora-commerce/mod-forms": patch
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-projects": patch
"@endora-commerce/mod-tasks": patch
---

Every admin date field is entered with the admin kit's `DateInput`, so it shows and reads the day
in the admin UI language instead of the browser's locale (`DD.MM.RRRR` for a Polish admin,
`MM/DD/YYYY` for an English one) and offers the kit's calendar:

- the kit: declared forms' date controls, the custom-field values panel and the custom-field list
  filters;
- CRM: the opportunity filters and board filters, the event dialog's date, the calendar's
  *Go to date*, the analytics range, the new-opportunity page and the opportunity's expected close;
- forms: the entries filter range; invoices and orders: the list filters;
- projects: the stage deadline, the analytics range, the new-project page and the overview's
  start date;
- tasks: the due and start dates on the new-task form, the task's facts and the list filters.

The values sent are unchanged (`YYYY-MM-DD`). The CRM and projects analytics range names an
inverted range once, for both days, rather than each day adding a bound error of its own. Date
and time fields (`datetime-local`) and time fields stay native.
