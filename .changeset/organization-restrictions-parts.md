---
"@endora-commerce/mod-organizations": patch
---

The allowed payment methods, delivery methods and warehouses on an organization's page load separately. When one of the modules that own them was switched off, or one list could not be read, the whole section showed an error. Now the part of a module that is off is left out and its stored list is kept on Save, and a list that cannot be read says so in its own place.
