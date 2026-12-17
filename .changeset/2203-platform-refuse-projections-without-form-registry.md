---
"@endora-commerce/platform": patch
---

`composeModules` refuses a composition that is given a `commandHookRegistry` with a `fieldSlotHook` declaring `projects`, but no `formRegistry`. It throws before the boot phase, naming each module and hook. Before, such a composition sealed without error and never applied the projection: the slot value was stored, but the core field it replaces was never derived from it. A root that passes a form registry, as every production root does, is unaffected.
