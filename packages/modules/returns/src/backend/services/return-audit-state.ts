/**
 * What a `returns` audit entry may say (issue #470, D-288;
 * `specs/conventions/audit-state.md`).
 *
 * The platform audit log is one global table read under `audit_log:read`
 * without Organization reach. A return case is `@OrgScoped`, so every entry
 * written about a case — and about the rows that belong to one (its shipments,
 * files, comments, consent) or move with it (an Organization merge) — carries
 * **names and structure**: ids, codes, booleans, counts, dates and the names
 * of the fields an erasure cleared. Its contact, address, comments, file names,
 * notes, reasons, amounts and its Organization or customer account stay out.
 *
 * No history reads a case's values back out of the audit log: the case row and
 * its child rows hold the current ones.
 *
 * The workflow configuration — statuses, transitions, reasons, clauses and
 * return delivery methods — is platform-global (`@GlobalEntity`), so its entries
 * may carry that configuration's own values (§5): a status's `defaultName`, a
 * method's `returnCost`. They never carry a case's.
 */

/**
 * Every top-level key an entry about a return case, or about a row of one, may
 * hold. Anything else is a value until somebody classifies it on purpose —
 * `backend/test/integration/returns/audit-state-sentinels.test.ts` holds every
 * such entry's recorded state to this list.
 */
export const RETURN_CASE_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // `return_case.create`: the kind and status by code, the order by id, counts.
  'kind',
  'orderId',
  'offPlatform',
  'statusCode',
  'lineCount',
  'attachmentCount',
  'clauseCount',
  // Also `return_case.consumer_withdrawal.classify` (issue #905), `.mark` and `.unmark` (issue #3722):
  // a boolean before and after.
  'consumerWithdrawal',
  // Issue #905, `return_case.goods_not_expected.set`: a boolean before and after, with `hasReason`.
  'goodsNotExpected',
  // `.mark`: whether it states another day than before — never the day, which goes with the customer's data.
  'receivedOnChanged',
  // Issue #905, `return_case.create`: the withdrawal statement by id, its door and scope by code,
  // and whether it came within the statutory period — never the name, the address or a product.
  'withdrawalStatementId',
  'withdrawalChannel',
  'withdrawalScope',
  'withinStatutoryPeriod',
  // Issue #905, `return_case.refund_account.*`: whether there is a number, whether it is another one,
  // and when and through whom the consumer consented — never the number or the note.
  'hasRefundAccount',
  'refundAccountReplaced',
  'refundMethodConsentAt',
  'refundMethodConsentSource',
  // Who filed or wrote it when that is not the actor: `'guest'`, and the guest's session by id;
  // `'customer'` when they filed in a system scope (issue #905).
  'by',
  'guestSessionId',
  // `return.status_changed`, `return_case.consumer_withdrawal.mark`: that a reason was given, never the reason.
  'hasReason',
  // `return.settled`: codes, booleans and line ids — never an amount or the note.
  'resolutionType',
  'currency',
  'settlementState',
  'correctiveInvoice',
  'refundMethodDiffers',
  'recomputedDefaultItemIds',
  'ceilingBoundItemIds',
  'refundedCharges',
  'hasNote',
  // Issue #2787 (PR 3): the kind of what was withheld, by line id — never the amount or the reason.
  'deductions',
  // Issue #2787 (PR 3), `return.settled` and `return_case.debit_note.record`: the
  // debit note's outcome code and the note by id — never its number.
  'debitNote',
  'debitNoteId',
  // Issue #2903, `return.settled`: the settlement finished an attempt an older version left
  // unfinished, and whether the operator, not a record, said what that attempt was.
  'earlierAttempt',
  'resolutionStatedByOperator',
  // Issue #2903: what the operator stated they checked — the switched-off modules by id, and
  // that the gateway's unconfirmed refund was not made.
  'nothingEarlierStatedFor',
  'refundStatedNotMade',
  'refundStatedMade',
  // Issue #2903, `return.settlement_decision_dropped`: why, by code.
  'cause',
  // `return_case.attachment.add`: the file by id and its type code, never its name.
  'attachmentId',
  'type',
  // `return_case.select_delivery_method`: the method by id and who bears the cost, never the cost.
  'returnDeliveryMethodId',
  'returnCostBearer',
  // `return_shipment.create` / `.receive`: the case by id, the direction and status codes.
  'returnCaseId',
  'direction',
  'status',
  // `return_case.alternative_consent.record` / `.revoke`: the resolution code, when, and its source code.
  // `return_case.withdrawal_received_at.set`: when the withdrawal was received, never the note.
  'resolution',
  'at',
  'source',
  // `return_case.reimbursement_exclusion.set` (issue #905): whether the case is outside the deadline, never why.
  'excluded',
  // `return_case.delivery_refused.set` (issue #2787): the refused-parcel mark, a boolean.
  'deliveryRefused',
  // `return_case.erase_personal_data` / `.guest_data.erase`: counts, the trigger code and the
  // names of the fields cleared; those also of `return_case.consumer_withdrawal.unmark`.
  'caseCount',
  'trigger',
  'fields',
  // Issue #905 — how many of them kept the refund account number for a payout: a count, never the number.
  'refundAccountsKept',
  // `return_case.tracking_link.reissue`: version numbers.
  'trackingVersion',
  // `return_case.comment.add_by_guest`: the comment by id and its length, never its text.
  'commentId',
  'length',
  // `return_case.merge_reassign`: the merge and the other Organization by id, and the rows moved.
  'mergeId',
  'loserId',
  'moved',
  'ids',
  // `return_case.corrective_invoice.record` (issue #2754): the refund and the correction by id,
  // the outcome code (`correctiveInvoice`) and the trigger code.
  'refundId',
  'correctiveInvoiceId',
  // Issue #2787 (Q-B): the return cases whose corrections carry a complaint's money, by id.
  'includedInReturnCaseIds',
  // Issue #3412: a settlement finished without its corrective invoice — the code it was refused
  // with, that the operator stated they paid the refund by hand, and the number and date of the
  // document that replaces the correction, which the entry has to name (owner decision).
  'correctionRefusedWith',
  'refundStatedPaidByHand',
  // Issue #905, `return_case.refund_payout.record`: whether the payout is confirmed, a boolean.
  'paidOut',
  'replacedByNumber',
  'replacedByDate',
  // Issue #905, `return_case.withdrawal_acknowledgement.send`: whether the acknowledgement was out before
  // and after, how many passes of the retry had failed, and the sender's answer by code — never the address.
  'acknowledged',
  'acknowledgementAttempts',
  'acknowledgementOutcome',
]);

/**
 * Every top-level key an entry about the platform-global workflow configuration
 * may hold: `return_status.*`, `return_reason.*`, `return_case_clause.*`,
 * `return_delivery_method.*`. `defaultName` and `returnCost` are that
 * configuration's own values (§5); a clause's label, text and link and a
 * reason's label are not recorded.
 */
export const RETURNS_CONFIGURATION_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // `return_status.*` and `.replace_transitions`.
  'code',
  'defaultName',
  'notifyCustomerOnEntry',
  'weight',
  'color',
  'isTerminal',
  'count',
  // `return_reason.*`.
  'appliesTo',
  'isActive',
  // `return_case_clause.*`: where and how it applies, its revision and languages — never its words.
  'salesChannelId',
  'mode',
  'hasLink',
  'revision',
  'languages',
  // `return_delivery_method.*`.
  'deliveryMethodId',
  'returnCost',
  'currency',
]);

/** Every top-level key any `returns` audit state may hold. */
export const RETURNS_AUDIT_KEYS: ReadonlySet<string> = new Set([...RETURN_CASE_AUDIT_KEYS, ...RETURNS_CONFIGURATION_AUDIT_KEYS]);
