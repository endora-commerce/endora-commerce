---
'@endora-commerce/mod-organizations': patch
---

**`Migration20261125T082019OrganizationsMergePointer` rolls back on a database that holds a merged organization** (issue #2014). Its `down()` restored `organizations_tax_id_presence` (`is_personal = (tax_id is null)`) and failed with a check violation once a merge had moved the loser's tax ID to the survivor. `down()` now gives each such archived loser a placeholder tax ID first (its own id without dashes, upper-cased) and then restores the rule, validated. The survivor keeps the tax ID it took, and the loser stays archived. Running `up()` again after the rollback succeeds.
