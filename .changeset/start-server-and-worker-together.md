---
'@endora-commerce/platform': patch
'@endora-commerce/mod-cms': patch
---

The server and the worker can be started at the same moment on the first start after an upgrade. Both register the modules the release adds, and before this the slower one could stop with a duplicate key on `module_registrations_pkey`. The slower one now leaves the row it finds as it is and reads its state. The seed of the system CMS hooks is fixed the same way.
