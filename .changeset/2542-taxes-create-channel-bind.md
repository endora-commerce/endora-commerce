---
"@endora-commerce/mod-taxes": patch
---

A new tax rule is bound to the system-default sales channel inside the `tax.upsert` Command's own transaction rather than after it commits, as a new category is. A create whose bind fails leaves no rule, no channel membership and no audit-log entry, and repeating it succeeds. With no system-default channel, creating a tax rule now fails as a whole with the same `500 INTERNAL` as before, instead of leaving a rule that belongs to no channel; changing an existing rule binds nothing and is unaffected. The membership's audit-log entry now names the operator who created the rule (issue #2542).
