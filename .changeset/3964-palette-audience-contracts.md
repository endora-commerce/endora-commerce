---
"@endora-commerce/contracts": minor
---

A manifest action may declare `audience: 'all-customers'` (#3964): the admin command palette then offers it only to an administrator who sees every customer, and leaves it out for one whose customer reach is restricted. New exports: `MODULE_ACTION_AUDIENCES`, `ModuleActionAudienceSchema` and the type `ModuleActionAudience`. It is a display rule; the route behind `targetRoute` still has to refuse such an administrator.

`ModuleActionSchema` and the `ModuleAction` type refuse any other value. `ModuleActionsManifestSchema`, and with it `ModuleManifestSchema` and `defineModuleManifest`, leave out an action whose `audience` this release does not know instead of refusing the manifest, so a module newer than the host still loads with that one action missing. An action without `audience` is unchanged.
