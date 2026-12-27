---
"@endora-commerce/cli": patch
---

`endora check` names the new repository check `check:setting-upgrade` and says why it does not apply to a module package: it compares the settings the platform declares with those of the repository's last release tag (#3482).
