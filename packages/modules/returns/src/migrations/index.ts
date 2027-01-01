/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array.
 *
 * The array is what the platform reads when this module is **installed**:
 * `src/packages/package-runtime.ts` takes `exported['migrations']` and refuses
 * the package outright when it is absent (D-168).
 *
 * Listed in ascending timestamp, which is the order of this module's own
 * migrations and of nothing else (feature 081): a manifest `dependencies` array
 * is the only thing ordering this block against another module's.
 *
 * The **named** exports stay beside the array, and the asymmetry with
 * `./backend` — which publishes an array and no named class (D-168) — is
 * deliberate. `db/migrations-registry.generated.ts` imports each class by name
 * from this specifier, and a migration class name is contract in a way an entity
 * class name is not: `mikro_orm_migrations` persists it, so it is a string every
 * already-migrated database holds.
 *
 * A class that is in neither the array nor the barrel is a migration that does
 * not run: `migration:pending` reports nothing pending and the first symptom is
 * a query against a table nobody created.
 */

import { Migration20260625T144227ReturnsInit } from './20260625T144227_returns_init.js';
import { Migration20260817T203206ReturnsRefundCorrectiveInvoiceOutcome } from './20260817T203206_returns_refund_corrective_invoice_outcome.js';
import { Migration20261024T174052ReturnsCaseItemDiscount } from './20261024T174052_returns_case_item_discount.js';
import { Migration20261108T023047ReturnsConsumerWithdrawal } from './20261108T023047_returns_consumer_withdrawal.js';
import { Migration20261108T125405ReturnsCaseChargeRefunds } from './20261108T125405_returns_case_charge_refunds.js';
import { Migration20261113T145001ReturnsAuthorizerStatusNotifications } from './20261113T145001_returns_authorizer_status_notifications.js';
import { Migration20261113T155433ReturnsOffPlatformComplaints } from './20261113T155433_returns_off_platform_complaints.js';
import { Migration20261116T104415ReturnsGuestComplaints } from './20261116T104415_returns_guest_complaints.js';
import { Migration20261217T180428ReturnsChildForeignKeys } from './20261217T180428_returns_child_foreign_keys.js';
import { Migration20261217T193830ReturnsCaseAttachmentAndOrderForeignKeys } from './20261217T193830_returns_case_attachment_and_order_foreign_keys.js';
import { Migration20261218T200247ReturnsLineForeignKeys } from './20261218T200247_returns_line_foreign_keys.js';
import { Migration20261218T210555ReturnsRefundCorrectiveInvoiceAwaiting } from './20261218T210555_returns_refund_corrective_invoice_awaiting.js';
import { Migration20261221T093810ReturnsCaseDeliveryRefused } from './20261221T093810_returns_case_delivery_refused.js';
import { Migration20261221T133825ReturnsDeductionKindAndDebitNote } from './20261221T133825_returns_deduction_kind_and_debit_note.js';
import { Migration20261226T082347ReturnsSettlementDecision } from './20261226T082347_returns_settlement_decision.js';
import { Migration20261226T091959ReturnsCaseLanguage } from './20261226T091959_returns_case_language.js';
import { Migration20261226T151200ReturnsRefundCreditDebtLowered } from './20261226T151200_returns_refund_credit_debt_lowered.js';
import { Migration20261226T165000ReturnsRefundCorrectionReplaced } from './20261226T165000_returns_refund_correction_replaced.js';
import { Migration20261227T180000ReturnsRefundAccount } from './20261227T180000_returns_refund_account.js';
import { Migration20261227T182000ReturnsRefundPayout } from './20261227T182000_returns_refund_payout.js';
import { Migration20261227T193000ReturnsReimbursementDeadline } from './20261227T193000_returns_reimbursement_deadline.js';
import { Migration20261228T120000ReturnsWithdrawalStatementSends } from './20261228T120000_returns_withdrawal_statement_sends.js';
import { Migration20261229T001718ReturnsWithdrawalMark } from './20261229T001718_returns_withdrawal_mark.js';
import { Migration20261229T031041ReturnsRefundAmountDueLowered } from './20261229T031041_returns_refund_amount_due_lowered.js';
import { Migration20261229T094500ReturnsRefundPaymentStatedReceived } from './20261229T094500_returns_refund_payment_stated_received.js';
import { Migration20261229T104500ReturnsGoodsNotExpected } from './20261229T104500_returns_goods_not_expected.js';
import { Migration20261229T105542ReturnsWithdrawalAcknowledgementRetries } from './20261229T105542_returns_withdrawal_acknowledgement_retries.js';
import { Migration20261229T111505ReturnsRefundAccountClearFailureNotified } from './20261229T111505_returns_refund_account_clear_failure_notified.js';
import { Migration20261229T131500ReturnsNothingOwed } from './20261229T131500_returns_nothing_owed.js';
import { Migration20261229T135132ReturnsWithdrawalAcknowledgementClaim } from './20261229T135132_returns_withdrawal_acknowledgement_claim.js';
import { Migration20261231T022006ReturnsLatePaymentDifference } from './20261231T022006_returns_late_payment_difference.js';
import { Migration20261231T120000ReturnsStatedCostBearer } from './20261231T120000_returns_stated_cost_bearer.js';
import { Migration20261231T120500ReturnsRetireCostBearerOutsideWindow } from './20261231T120500_returns_retire_cost_bearer_outside_window.js';

export const migrations = [
  Migration20260625T144227ReturnsInit,
  Migration20260817T203206ReturnsRefundCorrectiveInvoiceOutcome,
  Migration20261024T174052ReturnsCaseItemDiscount,
  Migration20261108T023047ReturnsConsumerWithdrawal,
  Migration20261108T125405ReturnsCaseChargeRefunds,
  Migration20261113T145001ReturnsAuthorizerStatusNotifications,
  Migration20261113T155433ReturnsOffPlatformComplaints,
  Migration20261116T104415ReturnsGuestComplaints,
  Migration20261217T180428ReturnsChildForeignKeys,
  Migration20261217T193830ReturnsCaseAttachmentAndOrderForeignKeys,
  Migration20261218T200247ReturnsLineForeignKeys,
  Migration20261218T210555ReturnsRefundCorrectiveInvoiceAwaiting,
  Migration20261221T093810ReturnsCaseDeliveryRefused,
  Migration20261221T133825ReturnsDeductionKindAndDebitNote,
  Migration20261226T082347ReturnsSettlementDecision,
  Migration20261226T091959ReturnsCaseLanguage,
  Migration20261226T151200ReturnsRefundCreditDebtLowered,
  Migration20261226T165000ReturnsRefundCorrectionReplaced,
  Migration20261227T180000ReturnsRefundAccount,
  Migration20261227T182000ReturnsRefundPayout,
  Migration20261227T193000ReturnsReimbursementDeadline,
  Migration20261228T120000ReturnsWithdrawalStatementSends,
  Migration20261229T001718ReturnsWithdrawalMark,
  Migration20261229T031041ReturnsRefundAmountDueLowered,
  Migration20261229T094500ReturnsRefundPaymentStatedReceived,
  Migration20261229T104500ReturnsGoodsNotExpected,
  Migration20261229T105542ReturnsWithdrawalAcknowledgementRetries,
  Migration20261229T111505ReturnsRefundAccountClearFailureNotified,
  Migration20261229T131500ReturnsNothingOwed,
  Migration20261229T135132ReturnsWithdrawalAcknowledgementClaim,
  Migration20261231T022006ReturnsLatePaymentDifference,
  Migration20261231T120000ReturnsStatedCostBearer,
  Migration20261231T120500ReturnsRetireCostBearerOutsideWindow,
];

export {
  Migration20260625T144227ReturnsInit,
  Migration20260817T203206ReturnsRefundCorrectiveInvoiceOutcome,
  Migration20261024T174052ReturnsCaseItemDiscount,
  Migration20261108T023047ReturnsConsumerWithdrawal,
  Migration20261108T125405ReturnsCaseChargeRefunds,
  Migration20261113T145001ReturnsAuthorizerStatusNotifications,
  Migration20261113T155433ReturnsOffPlatformComplaints,
  Migration20261116T104415ReturnsGuestComplaints,
  Migration20261217T180428ReturnsChildForeignKeys,
  Migration20261217T193830ReturnsCaseAttachmentAndOrderForeignKeys,
  Migration20261218T200247ReturnsLineForeignKeys,
  Migration20261218T210555ReturnsRefundCorrectiveInvoiceAwaiting,
  Migration20261221T093810ReturnsCaseDeliveryRefused,
  Migration20261221T133825ReturnsDeductionKindAndDebitNote,
  Migration20261226T082347ReturnsSettlementDecision,
  Migration20261226T091959ReturnsCaseLanguage,
  Migration20261226T151200ReturnsRefundCreditDebtLowered,
  Migration20261226T165000ReturnsRefundCorrectionReplaced,
  Migration20261227T180000ReturnsRefundAccount,
  Migration20261227T182000ReturnsRefundPayout,
  Migration20261227T193000ReturnsReimbursementDeadline,
  Migration20261228T120000ReturnsWithdrawalStatementSends,
  Migration20261229T001718ReturnsWithdrawalMark,
  Migration20261229T031041ReturnsRefundAmountDueLowered,
  Migration20261229T094500ReturnsRefundPaymentStatedReceived,
  Migration20261229T104500ReturnsGoodsNotExpected,
  Migration20261229T105542ReturnsWithdrawalAcknowledgementRetries,
  Migration20261229T111505ReturnsRefundAccountClearFailureNotified,
  Migration20261229T131500ReturnsNothingOwed,
  Migration20261229T135132ReturnsWithdrawalAcknowledgementClaim,
  Migration20261231T022006ReturnsLatePaymentDifference,
  Migration20261231T120000ReturnsStatedCostBearer,
  Migration20261231T120500ReturnsRetireCostBearerOutsideWindow,
};
