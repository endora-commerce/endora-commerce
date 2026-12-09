---
"@endora-commerce/mod-settings": patch
---

The Settings screen re-reads the module-presence payload after a saved write or a reset, so a
setting published as a surface flag updates the sidebar without a reload
(`specs/203-quote-led-crm/` R-11).
