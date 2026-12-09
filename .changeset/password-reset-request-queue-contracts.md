---
"@endora-commerce/contracts": minor
---

`CustomerPasswordResetPort` (`passwordResetService`) gains `countResetRequest(email, context?)`, which counts a self-service reset request in the customer authentication throttle and reads no account, and `issueResetToken(email)`, which looks the folded address up and, when an account has it, retires its earlier tokens and mints a new one without counting. `requestReset` is unchanged. See *The password-reset e-mail is sent by the worker process* in the 0.115.0 upgrade notes.
