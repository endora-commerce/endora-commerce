---
'@endora-commerce/mod-catalog': patch
---

A categories import that also writes URL keys now announces a category that was saved in the admin panel while the import ran. The import could put such a category back to the value in the file without saying so, and menus, search and the storefront kept showing the other value.
