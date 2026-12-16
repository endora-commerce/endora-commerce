---
"@endora-commerce/mod-organizations": patch
---

The new-organization e-mail the module composes itself, when no `new_org_registration` template is
defined, is written in the default language of the system-default sales channel whenever that
language is enabled on the Languages screen, not only in English or Polish; a language that is not
enabled gives English.
