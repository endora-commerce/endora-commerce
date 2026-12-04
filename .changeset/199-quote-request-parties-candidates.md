---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-organizations': patch
'@endora-commerce/mod-related-payers': patch
'@endora-commerce/mod-quote-requests': patch
---

**Quote request parties: payer candidates and branch search** (`specs/199-quote-request-parties/`).

`@endora-commerce/contracts`:

- `OrganizationDetailsPort.listTree(rootId, { limit? })` answers the tree rooted at an Organization, pre-order, root included, deleted Organizations left out, each node with its company tax ID (`organizationTreeListNodeSchema`, type `OrganizationTreeListNode`). It is a new required method: a hand-written implementation of the port must add it.
- `RelatedPayerLinkReadPort` (container name `relatedPayerLinkReadPort`) answers a buyer's payer links that are usable on a sales channel at an instant, with no person's permission asked.

`@endora-commerce/mod-organizations` implements `listTree`. `@endora-commerce/mod-related-payers` registers `relatedPayerLinkReadPort`, judged by the same rule as order placement. A quote with no recorded channel is judged on the default channel.

`@endora-commerce/mod-quote-requests` adds two admin routes, both gated on `rfqs:handle`:

- `GET /api/v1/admin/quote-requests/party-candidates`: the payer candidates of a branch (linked payers, the root of its tree, the branch itself), the preset payer and the contacts of the branch and its root, with their eligibility.
- `GET /api/v1/admin/quote-requests/branch-search`: Organizations found by name or tax ID, each tree expanded from its root and kept where the operator reaches.

The module now declares `addresses` as a dependency and `related_payers` as `degrades-without`. Without `related_payers` a quote has no linked payers.
