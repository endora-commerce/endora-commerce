---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": minor
"@endora-commerce/admin-shell": minor
"@endora-commerce/mod-i18n": patch
---

On `/platform/modules` a module that others need, or that needs one that is off, has a disabled switch with the reason beside it, instead of a confirmation that always ended in `409` (#3838). `ModulePresence` gains the optional `activationBlockedBy`: the modules a flip would be refused for, by the rule the refusal uses.
