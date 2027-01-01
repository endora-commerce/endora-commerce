/**
 * Who owns a quote's Opportunity at creation (`specs/209-quote-led-crm/` FR-017, research
 * R-04): the quote's assignee, else its creating administrator, else the Organization's default
 * rule. The named owner is written without the Sales-Rep check of an operator's assignment —
 * the quote's own assignment already passed its eligibility rule — but one CRM cannot hand an
 * Opportunity to (inactive, or no longer reaching the Organization) falls back to the default
 * rule, and that is logged.
 */
export interface QuoteLedOwnerSource {
  readonly assignedAdminUserId: string | null;
  readonly createdByAdminUserId: string | null;
}

export interface QuoteLedOwnerDeps {
  readonly isAssignable: (adminUserId: string, organizationId: string) => Promise<boolean>;
  readonly resolveDefault: (organizationId: string) => Promise<string | null>;
  readonly warn: (fields: Record<string, unknown>, message: string) => void;
}

export async function resolveQuoteLedOwner(
  organizationId: string,
  source: QuoteLedOwnerSource,
  deps: QuoteLedOwnerDeps,
): Promise<string | null> {
  const named = source.assignedAdminUserId ?? source.createdByAdminUserId;
  if (named === null) return deps.resolveDefault(organizationId);
  if (await deps.isAssignable(named, organizationId)) return named;
  deps.warn(
    {
      organizationId,
      adminUserId: named,
      from: source.assignedAdminUserId !== null ? 'quote_assignee' : 'quote_creator',
    },
    'crm: the owner a quote names cannot hold its opportunity; the default rule picks one',
  );
  return deps.resolveDefault(organizationId);
}
