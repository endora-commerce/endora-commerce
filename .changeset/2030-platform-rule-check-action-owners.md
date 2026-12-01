---
'@endora-commerce/platform': minor
---

**Who owns a rule-check-only writer's action** (issue #2030, owner ruling on #2086, `specs/193-admin-form-extensions/` `contracts/field-rules.md` §2).

- `writer-owner-not-a-dependency` reads the owner of a rule-check-only action from the manifests' new `ruleCheckActions` first. An action no manifest lists still belongs to the module that declares hookable actions in its namespace.
- `FormRegistry.seal` has three new refusals. `duplicate-rule-check-action`: two modules list one action in `ruleCheckActions`. `rule-check-action-hookable`: a listed action is a hookable action of any composed module. `shared-action-namespace`: two modules declare hookable actions in one namespace (the segment before the first dot). An overlay that names a hookable action in a core module's namespace now fails at boot; rename the action into the overlay's own namespace.
- `formDeclarationsFrom(manifests)` (`./composition`) carries `ruleCheckActions`, and `FormDeclarationsInput` gains it as an optional member.
