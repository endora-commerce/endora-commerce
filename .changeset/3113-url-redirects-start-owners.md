---
"@endora-commerce/mod-url-redirects": patch
---

A module switched from the command line while no backend process runs is now noticed when the backend starts: each channel's serving copy of the redirect map records the address-source owners it was compiled with, and a process that starts drops the copies compiled with other owners than the ones switched on, so the next read compiles them (issue #3113). A rule whose target's module was switched off during an upgrade stops applying, and one whose target's module was switched back on applies again, without saving a rule. A copy written before this release is compiled once more after it. When the record cannot be read, the start goes on as before, with a log line.
