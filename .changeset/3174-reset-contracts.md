---
"@endora-commerce/contracts": minor
---

New `CustomerPasswordResetPort.redeemReset`: sets the password as `confirmReset` does and answers `CustomerPasswordResetResult` (`{ customerAccountId, provenEmail }`): the address the reset link was sent to while the account still has it, `null` otherwise. `issueResetTokenForAccount` also answers `recipientEmail`, the address the link belongs to.
