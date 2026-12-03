---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-customer-accounts": minor
---

`CustomerAccountMemberCommandPort` gains `markEmailVerifiedCommand(customerAccountId, { verifiedAt })`,
returning a new `CustomerAccountEmailVerifiedCommand` whose result is a new
`CustomerAccountEmailVerifiedResult` (`{ customerAccountId, emailVerifiedAt }`) (issue #2128). It is
`customer_account.email_verified` — the Command `customerAccountCommandPort.markEmailVerified` runs in a
transaction of its own — as a Command factory, for a caller to run as a child through `ctx.run`, so the
stamp and its entry commit or roll back with the caller's write. An account already verified keeps its
first stamp and records nothing; an unknown id is refused `404 NOT_FOUND` inside the run, which fails the
caller's Command. `customerAccountCommandPort.markEmailVerified` is unchanged.

An implementation of `CustomerAccountMemberCommandPort` outside this repository must add the method.
