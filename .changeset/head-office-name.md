---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-organizations": minor
"@endora-commerce/mod-quote-requests": minor
"@endora-commerce/mod-i18n": patch
---

**Breaking.** A sales representative gets an organization above the one they look at by its name alone when they do not reach it. Answers to a platform administrator, and to a representative who reaches the whole tree, do not change.

- `GET /api/v1/admin/organizations/:id/ancestors`: such an organization is `{ name, outOfReach: true }`, in its place in the chain. It has no `id`, `parentId`, `depth` or `status`.
- `GET /api/v1/admin/organizations/:id/subtree` and `/ancestors`: an organization whose parent is out of reach has `parentId: null` and `parentOutOfReach: true`. A root has `parentId: null` alone.
- `GET /api/v1/admin/quote-requests/branch-search`: the `root` of a branch is `{ name, outOfReach: true }` in place of `{ organizationId, name, taxId }`. A search that matches an organization out of reach lists only the branches in reach below it.

A client that reads these answers checks for `outOfReach` before it uses an id. In `@endora-commerce/contracts` the items of `OrganizationAncestorsResponse` and the `root` of `AdminQuoteRequestBranchSearchResponse` are unions of the two shapes, so code that reads an id from them compiles only with that check.

The hierarchy on the organization page shows such an organization as plain text.
