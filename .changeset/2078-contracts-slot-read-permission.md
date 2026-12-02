---
'@endora-commerce/contracts': minor
---

**`AdminFieldContributionSchema` accepts `readPermission`** (issue #2078). Additive only.

- A slot contribution names the permission its module's admin reads are served under, the same code as the module's backend `readPermission`. The admin kit leaves the slot out for an operator who lacks it.
- `ExtensionAttributesSchema`'s documentation now lists a `readPermission` the actor lacks among the reasons a module's key is absent.
