---
"@endora-commerce/contracts": minor
---

New `CustomerPasswordResetPort.redeemReset`: sets the password as `confirmReset` does and answers `CustomerPasswordResetResult` (`{ customerAccountId, provenEmail }`), where `provenEmail` is the address the reset link was sent to. A link works only while the account has that address; otherwise it is refused with `400 TOKEN_INVALID_OR_EXPIRED`. `issueResetTokenForAccount` also answers `recipientEmail`, the address the link belongs to.
