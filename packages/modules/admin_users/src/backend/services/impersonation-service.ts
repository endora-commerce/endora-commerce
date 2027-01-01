import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  PRODUCT_VISIBILITY_RESTRICTED_REASON,
  type AuthSessionPort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { AdminUser } from '../entities/admin-user.entity.js';
import { ImpersonationReason } from '../entities/impersonation-reason.entity.js';
import type { AuditPort, PlatformLogger } from '@endora-commerce/platform/kernel';
import { impersonationStartAuditState } from './impersonation-audit-state.js';

/**
 * ImpersonationService (T189). Implements the switch-user pattern:
 *   - start(adminSessionId, customerAccountId, reason?) — destroys (no:
 *     DOES NOT destroy) the admin session, mints a new "impersonation"
 *     session whose customer scope is the target customer AND whose
 *     impersonatorAdminUserId is the original admin. The original admin
 *     session id is returned as a "shadow" cookie so end can restore it.
 *   - end(impersonationSessionId, adminShadowSessionId) — destroys the
 *     impersonation session, returns the (still alive) admin session id.
 *
 * The start's audit entry is committed BEFORE the cookie is minted (T179
 * "audit-before-cookie") so a partial failure can never leave an
 * impersonation cookie without an audit row.
 *
 * Issue #470 (D-288, `specs/conventions/audit-state.md`): the entry carries
 * the reason's shape and whether the start named an Organization — never the
 * reason or the Organization. The reason goes to `admin_impersonation_reasons`
 * in the same transaction as the entry, so neither row lands without the other.
 *
 * Issue #2474: the start and the end are access events, recorded where they
 * are decided, not Commands. Neither changes data beyond the session `auth`
 * keeps, and the reason row is the start entry's own free text, kept out of
 * the log — not business data. Both entries keep naming the impersonated
 * customer in `impersonatedCustomerAccountId`, which the audit log's customer
 * filter and recent activity read.
 *
 * `specs/202-product-visibility-rules/` (FR-099, FR-100, P2) — an administrator whose product
 * visibility is restricted cannot start one: on the buyer routes the session
 * acts as the customer, with no administrator line check. `start` refuses
 * after its own checks of the caller and before the target is looked up;
 * `assertMayStart` is the same check alone, for a route that has a target
 * lookup of its own in front of `start` (`customers`' impersonate route).
 */

/**
 * `specs/202-product-visibility-rules/` (FR-099, FR-100, FR-102; research R-25 decisions 2, 3) —
 * whether an administrator's product visibility is restricted (their role is
 * mapped to a category, or fail-closed). The composition answers it from
 * `product_visibility_rules` through the `degrades-without` shell: with that
 * module absent, disabled or switched off nobody is restricted. Read per call;
 * a failure is not caught.
 */
export interface AdminProductVisibilityRestriction {
  isRestricted(adminUserId: string): Promise<boolean>;
}

export interface ImpersonationStartResult {
  impersonationSessionId: string;
  impersonationCookieValue: string;
  impersonationExpiresAt: Date;
  adminShadowSessionCookieValue: string;
  impersonatedCustomerAccount: CustomerAccountRecord;
}

export interface ImpersonationEndResult {
  adminSessionCookieValue: string;
  adminSessionExpiresAt: Date;
}

export class ImpersonationService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** `auth`'s published session surface (feature 075, Phase C). */
    private readonly sessionPort: AuthSessionPort,
    /** `customer_accounts`' published read model — the impersonation target. */
    private readonly customerAccounts: CustomerAccountReadPort,
    private readonly auditLog: AuditPort,
    /** Required: a composition without it refuses to construct rather than start sessions nobody checked. */
    private readonly restriction: AdminProductVisibilityRestriction,
    /** The module's logger — a refused start is reported on it. */
    private readonly log: Pick<PlatformLogger, 'warn'>,
  ) {}

  /**
   * Spec 202 (FR-099, FR-100) — refuses an administrator whose product
   * visibility is restricted with `403 FORBIDDEN` and `details = { reason,
   * code }`, naming no category; resolves otherwise. Reads no customer,
   * organisation or session. One `warn` line per refusal; nothing is audited
   * (a refusal writes nothing). The restriction read is not caught.
   */
  async assertMayStart(adminUserId: string): Promise<void> {
    if (!(await this.restriction.isRestricted(adminUserId))) return;
    this.log.warn(
      { adminUserId, action: 'impersonation.start', reason: PRODUCT_VISIBILITY_RESTRICTED_REASON },
      'impersonation start refused: the administrator has restricted product visibility',
    );
    throw new HttpError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Your role has limited product visibility, so it cannot log in as a customer. Ask an administrator with full product visibility.',
      { reason: PRODUCT_VISIBILITY_RESTRICTED_REASON, code: 'product_visibility_restricted_impersonation_start' },
    );
  }

  async start(input: {
    adminUserId: string;
    /** Raw admin session cookie value — must be preserved as the shadow. */
    adminSessionCookieValue: string;
    customerAccountId: string;
    /**
     * Feature 040 — optional: standalone (org-less) customers have no
     * Organization. When provided it scopes the target lookup; when omitted
     * the target is found by id alone.
     */
    organizationId?: string | null;
    reason?: string;
    ip?: string;
    userAgent?: string;
    requestId?: string;
  }): Promise<ImpersonationStartResult> {
    const em = this.emFactory();

    if (!isUuidShape(input.adminUserId)) {
      throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Admin session required.');
    }
    const admin = await em.findOne(AdminUser, { id: input.adminUserId, deletedAt: null });
    if (!admin) {
      throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Admin session required.');
    }
    // Spec 202 (FR-099, P2) — after the checks of the caller, before the
    // target: a refused administrator learns nothing about the customer.
    await this.assertMayStart(admin.id);
    // `findInOrganization` is the two-argument form of the same lookup: the
    // membership check and the identity read in one query, which is what stops
    // the check being forgotten. The read includes soft-deleted accounts so a
    // deleted target in scope can be refused with its own code (issue #814);
    // the scope is decided first, so a deleted account outside it still reads
    // as absent. Both refusals come before the audit and the session: fail closed.
    const target =
      input.organizationId != null
        ? await this.customerAccounts.findInOrganization(
            input.customerAccountId,
            input.organizationId,
          )
        : await this.customerAccounts.findById(input.customerAccountId);
    if (!target) {
      throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
    }
    if (target.deletedAt !== null) {
      throw new HttpError(409, ERROR_CODES.CUSTOMER_ALREADY_DELETED, 'Customer is deleted.');
    }

    // Audit FIRST — partial failure leaves no dangling cookie. The reason row
    // and the audit entry commit together, or neither does.
    const reason = input.reason !== undefined && input.reason.length > 0 ? input.reason : null;
    await em.transactional(async (tx) => {
      const stored =
        reason === null
          ? null
          : tx.create(ImpersonationReason, {
              customerAccountId: target.id,
              organizationId: target.organizationId,
              actorAdminUserId: admin.id,
              reason,
            });
      // command-coverage-ignore: an access event, recorded where the start is decided; the session is minted by auth after commit, and the admin_impersonation_reasons row is this entry's own free text kept out of the log (#470, audit-state §3 valueChangeId), not business data.
      this.auditLog.recordWithin(tx, {
        actorAdminUserId: admin.id,
        impersonatedCustomerAccountId: target.id,
        action: 'impersonation.start',
        objectType: 'customer_account',
        objectId: target.id,
        stateBefore: null,
        stateAfter: impersonationStartAuditState({
          reason,
          reasonId: stored?.id ?? null,
          organizationScoped: input.organizationId != null,
        }),
        ...(input.ip !== undefined ? { ipAddress: input.ip } : {}),
        ...(input.userAgent !== undefined ? { userAgent: input.userAgent } : {}),
        ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
      });
    });

    const session = await this.sessionPort.createSession({
      kind: 'impersonation',
      customerAccountId: target.id,
      impersonatorAdminUserId: admin.id,
      ...(input.ip !== undefined ? { ipAddress: input.ip } : {}),
      ...(input.userAgent !== undefined ? { userAgent: input.userAgent } : {}),
    });

    return {
      impersonationSessionId: session.session.id,
      impersonationCookieValue: session.cookieValue,
      impersonationExpiresAt: session.expiresAt,
      adminShadowSessionCookieValue: input.adminSessionCookieValue,
      impersonatedCustomerAccount: target,
    };
  }

  async end(input: {
    impersonationSessionCookieValue: string;
    adminShadowCookieValue: string;
    ip?: string;
    userAgent?: string;
    requestId?: string;
  }): Promise<ImpersonationEndResult> {
    await this.endSession(input);

    // The shadow cookie is the unchanged original admin session — verify it
    // still resolves before handing it back. If somehow the admin session
    // expired during impersonation, return 401 so the client must re-login.
    const shadow = await this.sessionPort.loadSession(input.adminShadowCookieValue);
    if (!shadow || shadow.kind !== 'admin') {
      throw new HttpError(
        401,
        ERROR_CODES.UNAUTHORIZED,
        'Original admin session is no longer valid; please log in again.',
      );
    }

    return {
      adminSessionCookieValue: input.adminShadowCookieValue,
      adminSessionExpiresAt: shadow.session.expiresAt,
    };
  }

  /**
   * End the support session the cookie names and write `impersonation.end`,
   * without handing any administrator session back. `end` is this plus the
   * hand-back; issue #3912 — the storefront ends a session with its own cookie
   * alone, since the administrator's session lives on the API host.
   */
  async endSession(input: {
    impersonationSessionCookieValue: string;
    ip?: string;
    userAgent?: string;
    requestId?: string;
  }): Promise<void> {
    // Resolve current impersonation session to get the admin id for the audit
    // entry; then destroy it, then audit.
    const resolved = await this.sessionPort.loadSession(
      input.impersonationSessionCookieValue,
    );
    if (
      !resolved ||
      resolved.kind !== 'impersonation' ||
      !resolved.session.impersonatorAdminUserId ||
      !resolved.session.customerAccountId
    ) {
      throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'No active impersonation session.');
    }
    const adminId = resolved.session.impersonatorAdminUserId;
    const customerId = resolved.session.customerAccountId;

    // Destroy impersonation session — single use.
    await this.sessionPort.destroySession(resolved.session.id);

    // command-coverage-ignore: an access event, recorded where the end is decided; destroying the impersonation session is session bookkeeping, not a data change.
    await this.auditLog.record({
      actorAdminUserId: adminId,
      impersonatedCustomerAccountId: customerId,
      action: 'impersonation.end',
      objectType: 'customer_account',
      objectId: customerId,
      stateBefore: null,
      stateAfter: null,
      ...(input.ip !== undefined ? { ipAddress: input.ip } : {}),
      ...(input.userAgent !== undefined ? { userAgent: input.userAgent } : {}),
      ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    });
  }
}
