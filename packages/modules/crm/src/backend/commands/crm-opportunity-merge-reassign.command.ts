import type { EntityManager } from '@mikro-orm/postgresql';
import type { MergeStepInput } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';

/**
 * `crm.opportunity.merge_reassign` (`specs/192-organization-merge/` T062,
 * `contracts/participant-dispositions.md` §A) — one batch of the `crm`
 * participant of an Organization merge, as one Command: at most `batchSize`
 * references to the loser re-pointed at the survivor — an Opportunity's
 * Organization, then its payer Organization and the quote-led pairings
 * (`specs/203-quote-led-crm/` data-model §2), in that order, sharing the batch.
 * Each update is the loser-side consume (R-3), so a re-run finds only what is left.
 *
 * Irreversible, no event (R-13). Audit: `objectType` = `organization`,
 * `objectId` = the survivor, `stateAfter = { mergeId, loserId, moved, ids }`.
 */
/** Each reference this participant re-points: its count key and the table and column it lives in. */
const REFERENCES = [
  { key: 'CrmOpportunity.organizationId', table: 'crm_opportunities', column: 'organization_id' },
  { key: 'CrmOpportunity.payerOrganizationId', table: 'crm_opportunities', column: 'payer_organization_id' },
  { key: 'CrmQuoteOpportunity.organizationId', table: 'crm_quote_opportunities', column: 'organization_id' },
] as const;

export async function crmOpportunityMergeCounts(em: EntityManager, loserId: string): Promise<Record<string, number>> {
  const rows = await em.execute<Array<Record<string, number>>>(
    `select ${REFERENCES.map(
      (ref, i) => `(select count(*)::int from "${ref.table}" where "${ref.column}" = ?) as "c${i}"`,
    ).join(', ')}`,
    REFERENCES.map(() => loserId),
  );
  return Object.fromEntries(REFERENCES.map((ref, i) => [ref.key, Number(rows[0]?.[`c${i}`] ?? 0)]));
}

export interface CrmOpportunityMergeReassignResult {
  readonly moved: number;
  readonly ids: readonly string[];
}

export function makeCrmOpportunityMergeReassignCommand(input: MergeStepInput): Command<CrmOpportunityMergeReassignResult> {
  return {
    action: 'crm.opportunity.merge_reassign',
    objectType: 'organization',
    objectId: input.survivorId,
    run: async ({ em }) => {
      const ids: string[] = [];
      const batchSize = Math.max(1, input.batchSize);
      for (const ref of REFERENCES) {
        const left = batchSize - ids.length;
        if (left <= 0) break;
        const rows = await em.execute<Array<{ id: string }>>(
          `update "${ref.table}" set "${ref.column}" = ?, "updated_at" = now() where "id" = any(array(` +
            `select "id" from "${ref.table}" where "${ref.column}" = ? order by "id" limit ? for update)) returning "id"`,
          [input.survivorId, input.loserId, left],
        );
        ids.push(...rows.map((row) => row.id));
      }
      const result = { moved: ids.length, ids };
      if (ids.length === 0) return { result, skipAudit: true };
      return {
        result,
        before: null,
        after: { mergeId: input.mergeId, loserId: input.loserId, moved: ids.length, ids },
      };
    },
  };
}
