import type { EntityManager } from '@mikro-orm/postgresql';
import { creditDebtOf } from '../../domain/credit-debt.js';
import { nothingComesBack } from '../../domain/reimbursement-deadline.js';
import { Refund } from '../../entities/refund.entity.js';
import { ReturnCase } from '../../entities/return-case.entity.js';
import { ReturnCaseComment } from '../../entities/return-case-comment.entity.js';
import { ReturnCaseItem } from '../../entities/return-case-item.entity.js';
import { ReturnGuestVerification } from '../../entities/return-guest-verification.entity.js';
import { ReturnStatus } from '../../entities/return-status.entity.js';
import { ReturnWithdrawalStatement } from '../../entities/return-withdrawal-statement.entity.js';
import type { NotificationStore } from './dispatch.js';

/**
 * The notification job's reads over this module's tables
 * (`specs/180-off-platform-complaints/` research R-2). **Called inside the system
 * scope the worker enters** — there is no request behind a job, and the case is
 * read by id whoever owns it — so the reads still pass the tenancy guard, which
 * the scope opens; nothing here widens it.
 */
export function createNotificationStore(emFactory: () => EntityManager): NotificationStore {
  return {
    async loadCase(returnCaseId) {
      const em = emFactory();
      const rc = await em.findOne(ReturnCase, { id: returnCaseId });
      if (!rc) return null;
      const items = await em.find(ReturnCaseItem, { returnCaseId }, { orderBy: { id: 'asc' } });
      const refund = rc.resolutionType ? await em.findOne(Refund, { returnCaseId }) : null;
      return {
        id: rc.id,
        rmaNumber: rc.rmaNumber ?? null,
        kind: rc.kind,
        orderId: rc.orderId,
        salesChannelId: rc.salesChannelId,
        customerAccountId: rc.customerAccountId ?? null,
        organizationId: rc.organizationId ?? null,
        submittedAt: rc.submittedAt,
        lines: items.map((it) => ({ productName: it.productName, quantity: it.quantity })),
        // `specs/181-guest-complaints/` — what a guest's e-mail is addressed and linked by.
        contact: rc.contact ? { name: rc.contact.name, email: rc.contact.email } : null,
        personalDataErasedAt: rc.personalDataErasedAt ?? null,
        trackingVersion: rc.trackingVersion ?? null,
        settlement: rc.resolutionType
          ? {
              resolutionType: rc.resolutionType,
              currency: rc.currency,
              total: rc.totalRefundAmount,
              creditDebt: creditDebtOf(refund),
              amountDueLowered: refund?.amountDueLowered ?? null,
              withheld: items.flatMap((it) => (it.deductionAmount != null ? [it.deductionAmount] : [])),
            }
          : null,
        language: rc.language ?? null,
        statedCostBearer: rc.statedCostBearer ?? null,
        returnDeliveryMethodId: rc.returnDeliveryMethodId ?? null,
      };
    },
    async loadStatement(returnCaseId) {
      const em = emFactory();
      const row = await em.findOne(ReturnWithdrawalStatement, { returnCaseId });
      if (!row) return null;
      const rc = await em.findOne(ReturnCase, { id: returnCaseId });
      return {
        id: row.id,
        submittedAt: row.submittedAt,
        consumerName: row.consumerName ?? null,
        confirmationEmail: row.confirmationEmail ?? null,
        orderNumber: row.orderNumber,
        wholeOrder: row.scope === 'whole_order',
        lines: row.lines,
        notIncluded: row.notIncludedLines ?? [],
        refundAccountRejected: rc?.refundAccountRejected === true,
        goodsExpected: !(rc && nothingComesBack(rc)),
        acknowledgementSentAt: row.acknowledgementSentAt ?? null,
        copySentAt: row.acknowledgementCopySentAt ?? null,
      };
    },
    async markAcknowledged(statementId, copy, at) {
      const em = emFactory();
      if (copy) {
        // command-coverage-ignore: the copy's own delivery record, as below.
        await em.nativeUpdate(ReturnWithdrawalStatement, { id: statementId, acknowledgementCopySentAt: null }, { acknowledgementCopySentAt: at });
        return;
      }
      // command-coverage-ignore: when the statement's own e-mail went out is a delivery record
      // written by the worker, not a change anybody made.
      await em.nativeUpdate(ReturnWithdrawalStatement, { id: statementId, acknowledgementSentAt: null }, { acknowledgementSentAt: at });
    },
    async claimAcknowledgement(statementId, now, until) {
      // One statement of its own, committed at once: the claim is no transaction held open while the
      // mail server answers. Postgres takes the row's lock for the update, so of two at the same time
      // one finds the claim already there and changes nothing.
      // command-coverage-ignore: a claim to send is a delivery record, not a change anybody made.
      const claimed = await emFactory().nativeUpdate(
        ReturnWithdrawalStatement,
        {
          id: statementId,
          $or: [{ acknowledgementClaimedUntil: null }, { acknowledgementClaimedUntil: { $lte: now } }],
        },
        { acknowledgementClaimedUntil: until },
      );
      return claimed === 1;
    },
    async releaseAcknowledgement(statementId) {
      // command-coverage-ignore: as above.
      await emFactory().nativeUpdate(ReturnWithdrawalStatement, { id: statementId }, { acknowledgementClaimedUntil: null });
    },
    async loadGuestVerification(verificationId) {
      const row = await emFactory().findOne(ReturnGuestVerification, { id: verificationId });
      if (!row) return null;
      return {
        id: row.id,
        salesChannelId: row.salesChannelId,
        email: row.email,
        language: row.language,
        linkExpiresAt: row.linkExpiresAt,
        redeemedAt: row.redeemedAt ?? null,
      };
    },
    async loadComment(returnCaseCommentId) {
      const comment = await emFactory().findOne(ReturnCaseComment, { id: returnCaseCommentId });
      if (!comment) return null;
      return {
        id: comment.id,
        returnCaseId: comment.returnCaseId,
        body: comment.body,
        isCustomerVisible: comment.isCustomerVisible,
        notifyCustomer: comment.notifyCustomer,
      };
    },
    async loadStatus(code) {
      const status = await emFactory().findOne(ReturnStatus, { code });
      return status ? { code: status.code, name: status.name, defaultName: status.defaultName } : null;
    },
  };
}
