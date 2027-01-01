import {
  ERROR_CODES,
  customerDeletionCutoff,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CustomerAuthorityService } from './customer-authority-service.js';
import type { ModerationActor } from './customer-moderation-service.js';

/**
 * CustomerDeletionService — soft-delete and restore (feature 040, US7 /
 * FR-039).
 *
 * Deletion is a soft-disable: login is denied, the account is hidden, and
 * sessions are revoked; history (orders, RFQs, audit) is retained. Within the
 * retention window an authorized actor can restore. After it, `customer_accounts`
 * anonymizes the account, whether this module is switched on or not (issue
 * #3955), and a restore is impossible.
 *
 * The writes are `customer_accounts`' Commands, through
 * `customerAccountCommandPort` since `specs/186-aggregate-ports/` (issue
 * #1822); what is left here is the authority check and the restore window.
 */
export class CustomerDeletionService {
  constructor(
    private readonly accounts: Pick<CustomerAccountReadPort, 'findById'>,
    private readonly accountWrites: Pick<CustomerAccountCommandPort, 'softDelete' | 'restore'>,
    private readonly authority: CustomerAuthorityService,
    /**
     * `customers.deletion_retention_days` (issue #800) — {@link restore} reads
     * it so that the window it honours is the anonymization's, not a second one.
     */
    private readonly resolveRetentionDays: () => Promise<number>,
  ) {}

  async softDelete(
    customerAccountId: string,
    actor: ModerationActor,
  ): Promise<CustomerAccountRecord> {
    const customer = await this.load(customerAccountId);
    await this.assertAuthorized(actor, customer.organizationId);
    // The Command refuses a second deletion (`409 CUSTOMER_ALREADY_DELETED`)
    // and the last administrator of a company Organization (`409
    // ORG_OWNER_DEPLETION`; a personal Organization's sole member may go, PR-3),
    // and ends the account's sessions once the deletion has committed.
    return this.accountWrites.softDelete(customer.id);
  }

  async restore(
    customerAccountId: string,
    actor: ModerationActor,
  ): Promise<CustomerAccountRecord> {
    const customer = await this.load(customerAccountId);
    await this.assertAuthorized(actor, customer.organizationId);
    // FR-039 — past the window the account belongs to the sweep, whether or
    // not a tick has reached it yet. Without this an account whose personal
    // organisation the sweep already scrubbed (an interrupted cascade, #800)
    // could be restored into a soft-deleted organisation. A row that is not
    // deleted, or already anonymised, is the owner's answer to give.
    if (customer.deletedAt && !customer.anonymizedAt) {
      const cutoff = customerDeletionCutoff(await this.retentionDays(), new Date());
      if (customer.deletedAt < cutoff) {
        throw new HttpError(
          409,
          ERROR_CODES.CUSTOMER_RESTORE_WINDOW_ELAPSED,
          'The restore window has elapsed; this account is due for permanent anonymization.',
        );
      }
    }
    return this.accountWrites.restore(customer.id);
  }

  /** Without the period nobody knows whether the account is due already, so the restore waits. */
  private async retentionDays(): Promise<number> {
    try {
      return await this.resolveRetentionDays();
    } catch (error) {
      const refusal = new HttpError(
        503,
        ERROR_CODES.CUSTOMER_RESTORE_WINDOW_UNKNOWN,
        'The period in which this account can be restored could not be read. Try again in a moment.',
      );
      refusal.cause = error;
      throw refusal;
    }
  }

  private async load(id: string): Promise<CustomerAccountRecord> {
    const customer = await this.accounts.findById(id);
    if (!customer) {
      throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
    }
    return customer;
  }

  private async assertAuthorized(
    actor: ModerationActor,
    organizationId: string,
  ): Promise<void> {
    const allowed = await this.authority.canManageCustomer({
      isPlatformAdmin: actor.isPlatformAdmin,
      adminUserId: actor.adminUserId,
      customerOrganizationId: organizationId,
    });
    if (!allowed) {
      throw new HttpError(403, ERROR_CODES.FORBIDDEN, 'You are not allowed to manage this customer.');
    }
  }
}
