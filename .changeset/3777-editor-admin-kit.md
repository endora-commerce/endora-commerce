---
"@endora-commerce/admin-kit": minor
---

`CountrySelect` takes `required` (#3777): it marks the combobox input `aria-required`, so a screen reader announces a required country as required. It does not set native `required`. Leaving it out changes nothing.
