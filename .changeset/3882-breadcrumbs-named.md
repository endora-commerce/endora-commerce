---
"@endora-commerce/admin-shell": patch
"@endora-commerce/mod-cms": patch
"@endora-commerce/mod-dictionaries": patch
"@endora-commerce/mod-admin-search": patch
"@endora-commerce/mod-customer-accounts": patch
"@endora-commerce/mod-invoice-ledger": patch
---

Every admin screen has a breadcrumb in the panel's language (#3882). The trail of the shell's own screens now comes from their menu entries, as a module's does, and the screens without a menu entry set their own title. A screen that has neither still shows the words of its address: name it with `useBreadcrumbTrail`.
