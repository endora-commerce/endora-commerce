---
---

Lint only: every admin source, `admin-shell` and `page-builder-admin` included, is held to the whole list of admin-wide rules (#2533).

The audit rows of `module:install`, `module:uninstall`, `module:enable` and `module:disable` stay as they are; the command-coverage check now reads the reason beside them instead of a list (#2474).
