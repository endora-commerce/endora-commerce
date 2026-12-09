---
"@endora-commerce/contracts": minor
---

`CustomerPasswordResetPort` (`passwordResetService`) gains `countResetRequest(email, context?)`, which counts a self-service reset request in the customer authentication throttle and reads no account; `issueResetToken(email)`, which looks the folded address up and, when an account has it, retires its earlier tokens and mints a new one without counting; and `recordResetRequestThrottled(email, { retryAfterSeconds })`, which writes the `customer_account.authentication_throttled` audit log entry when an account has the address. `requestReset` is unchanged. See *The password-reset e-mail is sent by the worker process* in the 0.115.0 upgrade notes.
