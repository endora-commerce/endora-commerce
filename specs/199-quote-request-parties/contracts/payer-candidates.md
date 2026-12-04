# Contract: payer candidates (platform)

This is the seam through which `quote_requests` learns who may pay for a quote (research R-02,
P1, FR-001, FR-014, hole 1). There is no extension point for deployments (P1).

## 1. `relatedPayerLinkReadPort`: new port, owner `related_payers`

It goes in `packages/contracts/src/related-payers.ts`.

```ts
export interface LinkedPayer {
  linkId: string;
  payerOrganizationId: string;
  /** The link's allowed ∩ the payer's live billing addresses (one id when the link allows one). */
  billingAddressIds: readonly string[];
  addressScope: RelatedPayerAddressScopeKind; // 'all' | 'one'
}

/**
 * Container name: `relatedPayerLinkReadPort`. Owner: `related_payers`.
 * Consumer: `quote_requests` (`degrades-without`).
 *
 * The buyer Organization's payer links that `evaluateLinkUsability` answers `usable` for on
 * `salesChannelId` at `at`. That is the order-time test, without any person's permission.
 * The read runs under a system scope on the owner's side: the caller is an operator or a
 * system actor, not the buyer.
 *
 * Owner off: resolving throws `ModuleDisabledError`. The consumer asks
 * `effectiveState.isPresent('related_payers')` first and, when it is absent, uses no linked
 * payers.
 */
export interface RelatedPayerLinkReadPort {
  linkedPayers(
    buyerOrganizationId: string,
    opts: { salesChannelId: string | null; at: Date },
  ): Promise<readonly LinkedPayer[]>;
}
```

- **Channel**: `salesChannelId: null` means a quote from before channel attribution. It is
  judged on the default channel's `related_payers.enabled`.
- **Order**: the answer is ordered by link creation, oldest first.
- **Cache**: it may use `link-cache.ts` for the link rows. It must read the payer's status and
  billing addresses live.

## 2. `payerCandidates`: pure rule, owner `quote_requests`

It goes in `packages/modules/quote_requests/src/backend/services/payer-candidates.ts`.

```ts
type CandidateKind = 'linked' | 'root' | 'self';
interface PayerCandidate { organizationId: string; kind: CandidateKind; billingAddressIds?: readonly string[] }

function payerCandidates(input: {
  branchId: string;
  rootId: string;                 // = branchId for a root
  linked: readonly LinkedPayer[]; // [] when related_payers is absent
}): { candidates: PayerCandidate[]; preset: string | null };
```

**Candidates**, in this order:
1. each linked payer;
2. the root, unless it equals the branch;
3. the branch itself.

Organizations between the branch and the root are never candidates (PQ-1 = A).

An id that appears twice is kept once, with the first kind it got.

**Preset**:
- `linked.length === 1` → that payer;
- `linked.length > 1` → `null`;
- otherwise → the root, else the branch.

**Address of a payer on the quote** (FR-006): when the candidate is `linked`, its
`addressScope === 'one'` and `billingAddressIds.length === 1`, that address. Otherwise the
payer's default billing address. When there is none, no address.

## 3. `quote_requests` manifest edge

```ts
nonBindingDependencies: [
  {
    moduleId: 'related_payers',
    name: 'relatedPayerLinkReadPort',
    kind: 'degrades-without',
    whenAbsent: 'A quote request has no linked payer: its payer candidates are the root of the branch tree and the branch itself.',
    reason: 'Not `dependencies`: related_payers depends on orders → carts → quote_requests, so the edge would close a cycle, and the payer module would become a dead switch.',
  },
]
```

**Off-state test**: with `related_payers` off, the candidates endpoint answers root and self,
and a create that names a formerly linked payer is refused with `RFQ_PAYER_NOT_CANDIDATE`.

## 4. Where it is called

| Call site | When |
|---|---|
| `GET /admin/quote-requests/party-candidates` | the create screen, and the change dialog |
| `create_on_behalf` (admin route) | validate the named payer, or apply the preset; several links and none named → `RFQ_PAYER_REQUIRED` |
| `quoteRequestCommandPort.create` (FR-016) | as the route, but several links and none named → empty payer, no refusal (PQ-2) |
| `RfqService.createForCustomer` (submit, resubmit, clone) | preset, or `null` |
| `quote_request.share` | FR-012: the stored payer must still be a candidate |
| first `modify` / `approve` of an open shared request | FR-011, R3-1 |
| `change_parties` | payer pick, or branch change (the stored payer must be among the new branch's candidates) |
| `fill_parties` (CLI) | preset; `null` with several links |

## 5. Rejected seams

These were rejected (research R-02):
- `RelatedPayerPolicyPort.usablePayers`, which is gated on a person;
- reading the table directly;
- a `specs/188-policy-points/` policy point (P1: no extension point now).
