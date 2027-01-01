---
'@endora-commerce/contracts': minor
---

A module manifest may declare `erasurePorts: { uses, grants }` (issue #3915): the ports of other modules its erasure passes use, and its own ports that the passes of other modules may use. Optional; a manifest without it is unchanged.

New ports `AdminNotificationErasurePort` (`adminNotificationErasurePort`), `PersonalOrganizationCheckPort` (`personalOrganizationCheckPort`), `EmailDeliveryErasurePort` (`emailDeliveryErasurePort`) and `PaymentStatementReasonErasurePort` (`paymentStatementReasonErasurePort`), for another module's erasure pass. `PaymentRefundPort.eraseStatementReasons` is deprecated in favour of `PaymentStatementReasonErasurePort`, and `AdminNotificationRecordPort.rewordBySubjectWithin` in favour of `AdminNotificationErasurePort`.
