---
"@endora-commerce/contracts": minor
---

**Breaking.** `CustomerPasswordResetPort` gains the required method `redeemReset(rawToken, newPassword)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change. It sets the password as `confirmReset` does and answers `CustomerPasswordResetResult` (`{ customerAccountId, provenEmail }`), where `provenEmail` is the address the reset link was sent to. A link works only while the account has that address; otherwise it is refused with `400 TOKEN_INVALID_OR_EXPIRED`. `issueResetTokenForAccount` also answers `recipientEmail`, the address the link belongs to, and `CustomerAccountEmailVerifiedResult` has the optional `alreadyVerified`.
