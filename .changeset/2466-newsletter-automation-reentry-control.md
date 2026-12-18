---
"@endora-commerce/mod-newsletter": minor
---

The automation builder's **Trigger** card ends with a **Re-entry** choice (*Ponowne uruchomienie* in Polish): *Once per subscriber*, the default, or *Every time the trigger matches*, each with a one-line description of what it does. It sets the automation's `reentryPolicy` (`once` or `every_trigger`) through the existing create and update Commands. Before, the builder had no control for it, created every automation with `once` and kept the stored value on save, so `every_trigger` could be set only through the API. The choice counts as an unsaved change, Discard puts it back, and it is read-only without `newsletter:write`. The API, the stored data and enrolment are unchanged.
