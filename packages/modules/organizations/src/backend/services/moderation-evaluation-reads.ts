import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ORGANIZATION_POLICY_POINTS,
  policyReasonLabelKey,
  type ModerationEvaluationRecord,
  type ModerationReasonView,
  type OrganizationModerationReason,
  type OrganizationModerationSummary,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { OrganizationModerationEvaluation } from '../entities/organization-moderation-evaluation.entity.js';

/**
 * The admin reads of the moderation evaluations (`specs/188-policy-points/`
 * `contracts/organization-moderation-policy.md` §5, FR-040, FR-041, FR-044).
 *
 * **Both read across the tenant filter, and only after the route proved the
 * reach.** `OrganizationModerationEvaluation` is `@OrgScoped`, and the
 * Organization it belongs to is pending: by construction no sales
 * representative is assigned to it, so a representative's `allowed-set`
 * context — which the route's reach rule lets read an unassigned Organization
 * (D-3W) — would filter every row out and the queue would say "No automatic
 * evaluation" for an evaluated Organization. The list narrows its page to the
 * reach before asking, and the history route runs behind
 * `organizationInReach`, so each crosses the filter the sanctioned way —
 * `withSystemScope`, with a reason — over ids it has already been allowed.
 */

/** Resolves a key of `moduleId`'s bundle in `language`; answers `${moduleId}.${key}` for a miss. */
export type ModuleTranslate = (moduleId: string, key: string, language: TranslationLanguage) => Promise<string>;

const POINT_ID = ORGANIZATION_POLICY_POINTS.moderation.id;
const LATEST_LIMIT = 10;

/**
 * Labels the reasons in `language` from the bundle of each code's owner, once
 * per (owner, code). A missing label, an unreachable bundle or no translator
 * at all answers the code itself, never a placeholder (FR-041).
 */
export function reasonLabeller(
  translate: ModuleTranslate | undefined,
  language: TranslationLanguage,
): (reasons: readonly OrganizationModerationReason[]) => Promise<ModerationReasonView[]> {
  const cache = new Map<string, Promise<string>>();
  const label = (owner: string, code: string): Promise<string> => {
    const cacheKey = `${owner}\u0000${code}`;
    let answer = cache.get(cacheKey);
    if (answer === undefined) {
      const key = policyReasonLabelKey(POINT_ID, code);
      answer = translate
        ? translate(owner, key, language).then(
            (text) => (text === `${owner}.${key}` || text.trim() === '' ? code : text),
            () => code,
          )
        : Promise.resolve(code);
      cache.set(cacheKey, answer);
    }
    return answer;
  };
  return (reasons) =>
    Promise.all(
      reasons.map(async (reason) => ({
        code: reason.code,
        label: await label(reason.codeOwner, reason.code),
        moduleId: reason.moduleId,
        participantId: reason.participantId,
      })),
    );
}

interface LatestRow {
  organization_id: string;
  verdict: 'approve' | 'hold';
  reasons: OrganizationModerationReason[];
  created_at: Date | string;
}

/**
 * The latest evaluation of each of `organizationIds`, in one `distinct on`
 * query (`data-model.md` §5): the page's pending Organizations, already
 * narrowed to the caller's reach.
 */
export async function latestModerationSummaries(
  em: EntityManager,
  organizationIds: readonly string[],
  labelReasons: (reasons: readonly OrganizationModerationReason[]) => Promise<ModerationReasonView[]>,
): Promise<Map<string, OrganizationModerationSummary>> {
  const summaries = new Map<string, OrganizationModerationSummary>();
  if (organizationIds.length === 0) return summaries;
  const rows = await withSystemScope('organizations: the moderation queue reads the latest evaluation of the organizations in reach', () =>
    em.getConnection().execute<LatestRow[]>(
      `select distinct on ("organization_id") "organization_id", "verdict", "reasons", "created_at"
         from "organization_moderation_evaluations"
        where "organization_id" in (${organizationIds.map(() => '?').join(', ')})
        order by "organization_id", "created_at" desc, "id" desc`,
      [...organizationIds],
      'all',
      em.getTransactionContext(),
    ),
  );
  for (const row of rows) {
    summaries.set(row.organization_id, {
      verdict: row.verdict,
      evaluatedAt: new Date(row.created_at).toISOString(),
      reasons: await labelReasons(row.reasons),
    });
  }
  return summaries;
}

/** The latest ten evaluations of one Organization, newest first, for a route that has proved its reach. */
export async function listModerationEvaluations(
  em: EntityManager,
  organizationId: string,
  labelReasons: (reasons: readonly OrganizationModerationReason[]) => Promise<ModerationReasonView[]>,
): Promise<ModerationEvaluationRecord[]> {
  const rows = await withSystemScope("organizations: an Organization's moderation history, for an operator in its reach", () =>
    em.find(
      OrganizationModerationEvaluation,
      { organizationId },
      { orderBy: { createdAt: 'desc', id: 'desc' }, limit: LATEST_LIMIT },
    ),
  );
  return Promise.all(
    rows.map(async (row) => ({
      id: row.id,
      trigger: row.trigger,
      verdict: row.verdict,
      createdAt: row.createdAt.toISOString(),
      reasons: await labelReasons(row.reasons),
      failed: row.failed.map((entry) => ({ moduleId: entry.moduleId, participantId: entry.participantId, kind: entry.kind })),
      skipped: row.skipped.map((entry) => ({ moduleId: entry.moduleId, participantId: entry.participantId })),
      inputDigest: { ...row.inputDigest },
    })),
  );
}
