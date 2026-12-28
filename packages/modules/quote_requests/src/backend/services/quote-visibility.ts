import {
  quoteRequestVisibilitySettingSchema,
  type PermissionReadPort,
  type QuoteRequestVisibilitySetting,
  type SalesRepAssignmentPort,
} from '@endora-commerce/contracts';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { getTenantContext, orgConstraintFor, type TenantContext } from '@endora-commerce/platform/tenancy';
import { QUOTE_REQUESTS_SETTING_CODES } from '../../manifest.js';

/**
 * Which quote requests an administrator may see, beside their Organization reach
 * (`specs/222-quote-request-visibility/`).
 *
 * The module setting `quote_requests.visibility` decides. `everyone` — the default — adds
 * nothing: the tenant scope alone answers, as before. With `own`, an administrator without
 * `rfqs:see_all` sees a quote only when they raised it, are its assignee, or are assigned to its
 * Organization. The rule only ever **narrows**: every caller applies it after (or together with)
 * the tenant scope, never instead of it.
 *
 * It concerns administrators. The system — a worker, a subscriber, code under
 * `withSystemScope` — a customer and an API key are not narrowed; their own rules hold. Work done
 * on an administrator's behalf (`withSystemScopeActingFor`) is narrowed as that administrator is.
 *
 * Who is asking is read from the ambient tenant context, never from a parameter, so a route, a
 * Command and `quoteRequestReadPort` cannot disagree. Nothing here catches: a setting or a
 * permission that cannot be read fails the request instead of widening the answer, and a stored
 * value outside the enum is refused by the schema.
 *
 * An invisible quote is answered exactly as an unknown id: 404 by id, absence from lists, totals
 * and searches (Constitution XI).
 */

/** The permission that lifts the rule — never the Organization reach. */
export const RFQ_SEE_ALL_PERMISSION = 'rfqs:see_all';

/** What the rule reads of a quote. */
export interface QuoteVisibilityFacts {
  readonly organizationId: string;
  readonly createdByAdminUserId?: string | null | undefined;
  readonly assignedAdminUserId?: string | null | undefined;
}

/** The rule as it stands for one caller; `null` narrows nothing. */
export type QuoteVisibilityScope = {
  readonly adminUserId: string;
  /** The Organizations the administrator is assigned to. */
  readonly organizationIds: readonly string[];
} | null;

export interface QuoteVisibility {
  /** The rule for whoever the ambient context names. Throws without a context (fail-closed). */
  current(): Promise<QuoteVisibilityScope>;
  /** Whether the ambient caller may see this quote — asked beside the Organization reach. */
  sees(quote: QuoteVisibilityFacts): Promise<boolean>;
  /** Whether a **named** administrator may see this quote: who is told about it, not who asks. */
  seenBy(adminUserId: string, quote: QuoteVisibilityFacts): Promise<boolean>;
}

export interface QuoteVisibilityDeps {
  readonly settings: Pick<SettingsReadPort, 'get'>;
  /** `admin_roles`' `permissionService`: its read port plus the capability check it carries. */
  readonly permissions: Pick<PermissionReadPort, 'listPermissions'> & {
    hasPermission(adminUserId: string, permission: string): Promise<boolean>;
  };
  readonly salesRepAssignment: Pick<SalesRepAssignmentPort, 'listAssignedOrganizationIds'>;
  /** The ambient tenant context. Injectable for the unit test only. */
  readonly context?: () => TenantContext | undefined;
}

/** The pure statement of the rule; the two predicates below are its twins. */
export function quoteInScope(scope: QuoteVisibilityScope, quote: QuoteVisibilityFacts): boolean {
  return (
    scope === null ||
    quote.createdByAdminUserId === scope.adminUserId ||
    quote.assignedAdminUserId === scope.adminUserId ||
    scope.organizationIds.includes(quote.organizationId)
  );
}

/** The rule as a MikroORM condition over `QuoteRequest`, to put under `$and`; `null` adds none. */
export function quoteVisibilityWhere(scope: QuoteVisibilityScope): { $or: Record<string, unknown>[] } | null {
  if (scope === null) return null;
  return {
    $or: [
      { createdByAdminUserId: scope.adminUserId },
      { assignedAdminUserId: scope.adminUserId },
      ...(scope.organizationIds.length > 0 ? [{ organizationId: { $in: [...scope.organizationIds] } }] : []),
    ],
  };
}

/** The rule as SQL over an unaliased `quote_requests`; `null` adds none. */
export function quoteVisibilitySql(scope: QuoteVisibilityScope): { sql: string; params: readonly string[] } | null {
  if (scope === null) return null;
  const sql = ['"created_by_admin_user_id" = ?', '"assigned_admin_user_id" = ?'];
  if (scope.organizationIds.length > 0) {
    sql.push(`"organization_id" in (${scope.organizationIds.map(() => '?').join(', ')})`);
  }
  return { sql: `(${sql.join(' or ')})`, params: [scope.adminUserId, scope.adminUserId, ...scope.organizationIds] };
}

export function createQuoteVisibility(deps: QuoteVisibilityDeps): QuoteVisibility {
  const setting = (): Promise<QuoteRequestVisibilitySetting> =>
    deps.settings.get(QUOTE_REQUESTS_SETTING_CODES.VISIBILITY, null, quoteRequestVisibilitySettingSchema);

  const scopeOf = async (adminUserId: string): Promise<QuoteVisibilityScope> => {
    if (await deps.permissions.hasPermission(adminUserId, RFQ_SEE_ALL_PERMISSION)) return null;
    return { adminUserId, organizationIds: await deps.salesRepAssignment.listAssignedOrganizationIds(adminUserId) };
  };

  const current = async (): Promise<QuoteVisibilityScope> => {
    // Asked first for its refusal: no tenant context, or an unresolved one, throws.
    const context = (deps.context ?? getTenantContext)();
    orgConstraintFor(context);
    if (context === undefined || context.actor.kind !== 'admin') return null;
    if ((await setting()) === 'everyone') return null;
    if (!context.actor.id) {
      throw new Error('quote_requests: an administrator with no id asked for quote requests, so what they may see cannot be decided.');
    }
    return scopeOf(context.actor.id);
  };

  return {
    current,
    sees: async (quote) => quoteInScope(await current(), quote),
    async seenBy(adminUserId, quote) {
      if ((await setting()) === 'everyone') return true;
      return quoteInScope(await scopeOf(adminUserId), quote);
    },
  };
}
