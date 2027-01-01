---
'@endora-commerce/contracts': minor
---

**Breaking.** Two ports have a new required method (issue #3892): `CartWritePort.previewItem`, the working basket `addItems` would write for one line, and `OrderCommandPort.previewTotal`, what `place` would charge for a basket. Neither writes anything. An overlay or a test that implements one of these interfaces in full adds the method; callers need no change.

`quickOrderOneClickEligibilitySchema` gains the optional `total` and `totalRefusal`, and `quickOrderOneClickRequestSchema` the optional `expectedTotal`.
