---
"@endora-commerce/admin-kit": minor
"@endora-commerce/mod-i18n": patch
---

Add `DateInput` (and its `DateInputProps` type) to `@endora-commerce/admin-kit/ui`: a calendar-date
field in the admin UI language, for admin code that used `<input type="date">`, whose placeholder
and day / month / year order follow the browser's locale instead.

It takes and gives back `YYYY-MM-DD` (`''` for none), as the native control does:
`<DateInput value={date} min={from} max={to} onChange={(value) => setDate(value)} />`. It shows the
date in the order and with the separators of the translation context's language
(`MM/DD/YYYY` in English, `DD.MM.RRRR` in Polish), reads loosely typed dates, steps the day, month
or year under the caret with ArrowUp / ArrowDown within `min` / `max`, and refuses a date that does
not exist with a visible, linked error and a custom validity. `onChange` receives `''` while the
text is empty, incomplete or not a date. `id`, `disabled`, `required`, `readOnly`, `aria-*` and
`className` reach the `<input>`, so `FormField` names and describes it like an `Input`. There is no
calendar popover.

Ship its `core` translation keys, `common.dateInput.*`, in English and Polish. No existing export
changes.
