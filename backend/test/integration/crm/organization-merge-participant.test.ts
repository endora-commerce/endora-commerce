import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  expectOrganizationParticipantConforms,
  insertOrganizationPair,
} from '../../helpers/organization-merge-conformance.js';
import { seedAnalyticsOpportunity } from '../../helpers/seed-crm-analytics.js';
import { CrmOpportunityMergeParticipant } from '../../../../packages/modules/crm/src/backend/merge/organization-merge-participant.js';

/**
 * `specs/192-organization-merge/` T062 — the `crm` participant of an
 * Organization merge over a real database: the loser's Opportunities are
 * re-pointed through `crm.opportunity.merge_reassign`, held to
 * `expectMergeParticipant`.
 */
describe('Organization merge — the crm participant', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const opportunity = (organizationId: string) =>
    seedAnalyticsOpportunity(h.em().fork(), {
      organizationId,
      statuses: [['new', new Date().toISOString()]],
    });

  it('re-points the loser’s Opportunities (conformance)', async () => {
    const ids = await insertOrganizationPair(h);
    const outcome = await expectOrganizationParticipantConforms({
      h,
      moduleId: 'crm',
      key: 'organization-opportunities',
      ids,
      build: (commandBus: Pick<CommandBus, 'run'>) => new CrmOpportunityMergeParticipant({ emFactory: () => h.em(), commandBus }),
      seed: async ({ survivorId, loserId }) => {
        await opportunity(loserId);
        await opportunity(loserId);
        await opportunity(loserId);
        await opportunity(survivorId);
      },
      snapshot: ({ survivorId, loserId }) =>
        h
          .em()
          .fork()
          .getConnection()
          .execute(`select "id","organization_id" from "crm_opportunities" where "organization_id" in (?, ?) order by "id"`, [
            survivorId,
            loserId,
          ]),
    });
    expect(outcome.moved).toBe(3);
  });

  // `specs/203-quote-led-crm/` T014 — the payer Organization and the quote-led pairing follow too.
  it('re-points the loser as payer and its quote-led pairings (conformance)', async () => {
    const ids = await insertOrganizationPair(h);
    const sql = (q: string, params: unknown[] = []) => h.em().fork().getConnection().execute(q, params);
    const outcome = await expectOrganizationParticipantConforms({
      h,
      moduleId: 'crm',
      key: 'organization-opportunities',
      ids,
      batchSize: 2,
      build: (commandBus: Pick<CommandBus, 'run'>) => new CrmOpportunityMergeParticipant({ emFactory: () => h.em(), commandBus }),
      seed: async ({ survivorId, loserId }) => {
        await opportunity(loserId);
        const paid = await opportunity(survivorId);
        await sql(`update "crm_opportunities" set "payer_organization_id" = ? where "id" = ?`, [loserId, paid.id]);
        await sql(
          `insert into "crm_quote_opportunities" ("id", "quote_request_id", "quote_business_id", "organization_id", "state", "skip_reason", "created_at", "updated_at")
           values (gen_random_uuid(), gen_random_uuid(), 'Q-MERGE-1', ?, 'skipped', 'mode_off', now(), now())`,
          [loserId],
        );
      },
      snapshot: async ({ survivorId, loserId }) => ({
        opportunities: await sql(
          `select "id","organization_id","payer_organization_id" from "crm_opportunities"
            where "organization_id" in (?, ?) or "payer_organization_id" in (?, ?) order by "id"`,
          [survivorId, loserId, survivorId, loserId],
        ),
        pairings: await sql(
          `select "id","organization_id" from "crm_quote_opportunities" where "organization_id" in (?, ?) order by "id"`,
          [survivorId, loserId],
        ),
      }),
    });
    expect(outcome.moved).toBe(3);
    const left = await sql(
      `select (select count(*)::int from "crm_opportunities" where "organization_id" = ? or "payer_organization_id" = ?) as "o",
              (select count(*)::int from "crm_quote_opportunities" where "organization_id" = ?) as "q"`,
      [ids.loserId, ids.loserId, ids.loserId],
    );
    expect(left[0]).toEqual({ o: 0, q: 0 });
  });
});
