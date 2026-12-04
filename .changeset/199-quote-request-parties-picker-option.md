---
'@endora-commerce/admin-kit': minor
---

**Pickers name the chosen option to their caller** (`specs/199-quote-request-parties/`, checkpoint B D-4).

`OrganizationPicker` and `CustomerPicker` take an optional `onSelectOption(option)`, called beside `onChange` with the chosen option's `{ value, label }`, or `null` when the choice is cleared. A caller that names the choice elsewhere, such as a filter chip, can keep the name once the rows it read no longer carry it. `onChange` is unchanged.
