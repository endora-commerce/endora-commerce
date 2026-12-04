---
'@endora-commerce/contracts': patch
---

The `MembershipPort` JSDoc now says that `409 ORG_OWNER_DEPLETION` also refuses a move of the last active Administrator into its own Organization with a role other than *Administrator* (issue #2226). Only JSDoc changes; no signature or schema changes.
