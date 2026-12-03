---
"@endora-commerce/mod-organizations": minor
---

Following an e-mail verification link (`POST /api/v1/auth/email-verification/verify`) is one Command,
`organization.email_verified`, on the Command Bus (issue #2128). The token is consumed under a row lock,
and the account's stamp (`customer_account.email_verified`) and the registrant's join-request submit
(`organization.join_request.submit`) run as its children, so the stamp, the submit, the token, their audit
entries and the `organization.verified.v1` event commit together or not at all; a failing step leaves the
link valid. The audit action, its `{ customerAccountId }` after-state and the event payload are unchanged.

Two clicks on one link at the same moment no longer both succeed: the second waits on the token's row and
is refused `400 TOKEN_INVALID_OR_EXPIRED` with nothing written — no second entry, no second event and no
second join-request submit.
