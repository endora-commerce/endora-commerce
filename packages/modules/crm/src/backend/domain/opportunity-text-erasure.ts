import type { CrmOpportunityValueState } from '../entities/crm-opportunity-value-change.entity.js';

/**
 * What the removal of texts after an anonymisation (issue #3914) decides without a database.
 */

/** The dash an automatically created Opportunity's title puts between the document and the Organization. */
export const AUTOMATIC_TITLE_SEPARATOR = ' — ';

/**
 * A title cut to its document's number, where it starts with one of `numbers` and the dash; any
 * other title as it is. Everything after the number goes, also when somebody edited that part.
 */
export function withoutOrganizationName(title: string, numbers: readonly string[]): string {
  return numbers.find((number) => number !== '' && title.startsWith(`${number}${AUTOMATIC_TITLE_SEPARATOR}`)) ?? title;
}

/** The quote triggers whose stored reason may be somebody's words; every other one stores its own sentence. */
export const TYPED_REASON_TRIGGERS: readonly string[] = ['rejected', 'canceled', 'draft_discarded'];

/** Both sides of a stored change with `field` passed through `erase`; `null` when nothing changes. */
export function rewrittenValues(
  change: { readonly before?: CrmOpportunityValueState | null; readonly after?: CrmOpportunityValueState | null },
  field: string,
  erase: (value: string) => string | null,
): { before: CrmOpportunityValueState | null; after: CrmOpportunityValueState | null } | null {
  let changed = false;
  const side = (state: CrmOpportunityValueState | null | undefined): CrmOpportunityValueState | null => {
    const value = state?.[field];
    if (state == null || typeof value !== 'string') return state ?? null;
    const kept = erase(value);
    if (kept === value) return state;
    changed = true;
    return { ...state, [field]: kept };
  };
  const before = side(change.before);
  const after = side(change.after);
  return changed ? { before, after } : null;
}
