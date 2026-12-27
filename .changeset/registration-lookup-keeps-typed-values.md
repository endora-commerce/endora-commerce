---
'@endora-commerce/mod-organizations': patch
---

On the storefront's registration form, the company data fetched from the registry no longer overwrites what the buyer typed while the answer was on its way. An answer about a tax ID or a country the buyer has changed since is dropped. Changing the tax ID or the country afterwards clears the name and address that only the registry filled in, and keeps what the buyer typed.
