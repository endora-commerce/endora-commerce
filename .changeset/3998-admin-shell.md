---
"@endora-commerce/admin-shell": patch
---

On the Modules screen, the dependency refusals (`MODULE_DEPENDENTS_PRESENT`, `MODULE_DEPENDENCIES_ABSENT`), the connector refusals (`PIM_CONNECTOR_ALREADY_ACTIVE`, `ERP_CONNECTOR_ALREADY_ACTIVE`) and a row's list of the modules it needs name each module by the name its own row shows, and by its id only when the screen lists no such module. `activationErrorMessage` takes an optional fourth argument, `nameOf(moduleId)`; `ModuleActivationControl` takes an optional `nameOf` prop (#3998).
