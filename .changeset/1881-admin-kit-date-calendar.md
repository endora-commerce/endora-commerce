---
"@endora-commerce/admin-kit": minor
"@endora-commerce/mod-i18n": patch
---

`DateInput` (`@endora-commerce/admin-kit/ui`) gains a calendar: a button inside the field opens a
date-picker dialog whose month and weekday names come from `Intl` in the admin UI language, with
the week starting on that language's first day (Sunday in English, Monday in Polish). Days outside
`min` / `max` are disabled. The keyboard works as the WAI-ARIA date-picker pattern describes
(arrows, PageUp / PageDown with and without Shift, Home / End, Enter / Space, Escape), and
Alt+ArrowDown in the field opens it. A picked day reaches the call site as `YYYY-MM-DD` through
the existing `onChange`.

The calendar is on by default. The new optional prop `calendar={false}` leaves it out, and a
read-only field never shows it. No existing prop changes, and no dependency is added.

Ship its `core` translation keys, `common.dateInput.calendar.*`, in English and Polish.
