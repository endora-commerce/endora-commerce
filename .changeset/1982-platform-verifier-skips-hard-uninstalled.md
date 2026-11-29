---
'@endora-commerce/platform': patch
---

**The side-table verifier no longer refuses to boot after `module:uninstall --hard` of a package that declares `extends`** (issue #1982). A hard uninstall runs the package's `down()`, which drops its side tables, and deletes its `module_registrations` row. The package was still discovered, so its declaration still resolved, and the next boot (and `migrate`) stopped with `table-missing`.

The verifier now leaves a package with no registration row unjudged: none of its declarations raises a finding or gets a `module:schema-extensions list` row, and a side table of its that survived is not reported as undeclared. A soft uninstall, a disabled module and an operator switch-off keep the row and the tables, so they are verified as before. A core or overlay module is verified as before too, because boot converges it back to `installed`. The registry is read only when a package's declaration has a finding, so the success path is still one catalog query.
