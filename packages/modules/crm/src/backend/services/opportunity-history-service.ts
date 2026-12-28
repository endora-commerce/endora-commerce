import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminUserReadPort, OpportunityHistoryQuery, OpportunityHistoryResponse } from '@endora-commerce/contracts';
import { readRecordHistory, withoutCustomFields, type AuditPort } from '@endora-commerce/platform/kernel';
import { CrmOpportunityValueChange } from '../entities/crm-opportunity-value-change.entity.js';
import { loadOpportunity } from './opportunity-access.js';
import type { ReferenceService } from './reference-service.js';

export interface OpportunityHistoryServiceDeps {
  emFactory: () => EntityManager;
  /** The kernel's audit port — a platform service, read like `audit_logs`' own route reads it. */
  auditLog: Pick<AuditPort, 'query'>;
  /** `admin_users`' read port — lazy, resolved per call. */
  adminUsers: AdminUserReadPort;
  /** What the tokens of an audited text name, for the reader. */
  references: Pick<ReferenceService, 'resolveMany'>;
  /**
   * Feature 162 (owner ruling P2 = a) — whether the caller may read custom
   * fields (`custom_fields:read`). Without it, no entry serves the
   * Opportunity's custom-field values.
   */
  mayReadCustomFields: () => Promise<boolean>;
}

/** The audited keys that hold a text which may carry reference tokens. */
const TEXT_FIELDS = ['description'] as const;

/** The texts of one audited state — as it was, or as it is. */
function textsOf(state: unknown): string[] {
  if (state === null || typeof state !== 'object' || Array.isArray(state)) return [];
  return TEXT_FIELDS.map((field) => (state as Record<string, unknown>)[field]).filter(
    (value): value is string => typeof value === 'string' && value !== '',
  );
}

/** The object type every Command about an Opportunity, or anything hanging on it, is recorded under. */
export const OPPORTUNITY_AUDIT_OBJECT_TYPE = 'crm_opportunity';

/**
 * The change history of an Opportunity
 * (`specs/143-crm-sales-opportunities/research.md` R-16).
 *
 * **The audit log is the history.** Every write about an Opportunity is a
 * Command recorded against `crm_opportunity` and the Opportunity's id, in the
 * transaction of the write, so this cannot disagree with the data — and it is
 * the whole of it: an edit, a status change (with what caused it, and the
 * Order when an Order did), a link, an assignment, a tag change, a note, a
 * message, an attachment.
 *
 * **Tenant scope comes from the parent.** An audit entry is not any
 * Organization's row, so nothing filters a read of one. The Opportunity is
 * loaded through the scoped EntityManager first — absent or out of scope is the
 * same 404 — and only then are the entries of *that id* read.
 *
 * Served to `crm:read`, not `audit_log:read`: a Sales Rep reads what happened
 * to their Opportunity without being given the platform's whole audit log.
 *
 * **The values come from the Opportunity's own store** (issue #470, D-288).
 * Since #470 an entry names what a write changed (`changedFields`,
 * `changedCustomFields`) and points at a `crm_opportunity_value_changes` row
 * by `valueChangeId`; the row is read by this Opportunity's id, after the
 * Opportunity was loaded through the scoped EntityManager, and its values are
 * served in place of the names. Entries written before #470 still carry their
 * values in the audit row and are served as they are: nothing rewrites them.
 *
 * **A text is returned as it was audited, tokens and all**, with what its
 * tokens name beside it — resolved now, for this reader, under the rule every
 * other text of the module is read by (User Story 18; research N-M6). The
 * audit entry itself is never rewritten.
 *
 * **A history that is cut says that it is.** Past the reach of every record
 * history (`readRecordHistory`) there
 * is no next page; the last page then carries `truncated: true`. `hasMore`
 * keeps its one meaning — a next page exists and `cursor` asks for it.
 *
 * **Custom-field values need `custom_fields:read`** (feature 162, owner ruling
 * P2 = a). `crm:read`'s `requires` is advisory, so a reader may hold it alone;
 * for that reader every entry's `before` and `after` are served without
 * `customFieldValues`, decided here, server-side, once per page.
 *
 * The `action` of an entry is the Command's (`crm.opportunity.transition`); the
 * Admin UI labels it with `auditLog.<action>` from this module's bundle.
 */
export class OpportunityHistoryService {
  constructor(private readonly deps: OpportunityHistoryServiceDeps) {}

  async list(
    opportunityId: string,
    query: OpportunityHistoryQuery,
  ): Promise<OpportunityHistoryResponse> {
    const em = this.deps.emFactory();
    const opportunity = await loadOpportunity(em, opportunityId);
    return readRecordHistory(this.deps, {
      objectType: OPPORTUNITY_AUDIT_OBJECT_TYPE,
      objectId: opportunity.id,
      query,
      // By this Opportunity's id, so a pointer to another one's row reads nothing. A row holds a
      // value for every name its entry carries, `value` as an amount and a currency.
      valueChanges: async (ids) => {
        const rows = await em.find(CrmOpportunityValueChange, { opportunityId: opportunity.id, id: { $in: [...ids] } });
        return new Map(
          rows.map((row) => [row.id, { before: row.before ?? null, after: row.after ?? null, holdsEveryName: true }]),
        );
      },
      serve: async (entries) => {
        // One resolution for the whole page, as a page of comments has.
        const references = await this.deps.references.resolveMany(
          entries.map((entry) => [...textsOf(entry.before), ...textsOf(entry.after)].join('\n')),
        );
        // `customFieldCarry` names keys and reasons, never a value, and stays.
        const visible = (await this.deps.mayReadCustomFields()) ? (state: unknown) => state : withoutCustomFields;
        return entries.map((entry, index) => ({
          before: visible(entry.before),
          after: visible(entry.after),
          references: references[index] ?? [],
        }));
      },
    });
  }
}
