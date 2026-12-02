---
"@endora-commerce/cli": minor
---

`check:merge-participation` now prints an advisory, never a finding and never a non-zero exit, for
an Organization or Project reference it cannot see: a persisted `<p>Type` or `<p>Kind` column beside
a string-typed `<p>Id`, `<p>Key` or `<p>Ref` column of the same entity that no `merge.participates`
reference of the module names. The pair is silenced by declaring it (with
`polymorphic: { discriminator, value }` where it applies) or by a
`// merge-participation: no-host-reference — <reason>` comment on either property. New exports from
`@endora-commerce/cli/rules/merge-participation.js`: `polymorphicCandidatesFromSource`,
`polymorphicReferenceAdvisories`, `describeAdvisory` and the `PolymorphicCandidate` and
`PolymorphicAdvisory` types. `endora check` prints the advisories on the rule's lines as
`advisory`; `RuleResult` gains an optional `advisories` field, which is never counted and never
changes the exit code.
