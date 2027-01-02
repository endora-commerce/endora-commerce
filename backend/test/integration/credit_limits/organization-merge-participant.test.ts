import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CreditTopupPort, CreditTopupReadPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  composedOrganizationParticipant,
  expectComposedOrganizationParticipant,
  insertCompanyOrganization,
  mergeSql,
  seedRows,
} from '../../helpers/organization-merge-conformance.js';

/**
 * `specs/192-organization-merge/` T046 — the `credit_limits` participants
 * (OQ-8): the survivor keeps its limit, or takes the loser's when it has none
 * (`credit-limit`, configuration, S+f); the loser's reservations and return
 * top-ups become the survivor's, and reservations held on the loser's limit
 * move onto the survivor's, which may put it over its limit — the preview warns
 * and does not refuse (`credit-exposure`, records, R).
 */
describe('credit_limits — Organization merge participants', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const limit = (id: string, organizationId: string, amount: number, currency = 'PLN') =>
    [
      `insert into "credit_limits" ("id","organization_id","granted_amount","currency","created_at","updated_at") values (?, ?, ?, ?, now(), now())`,
      [id, organizationId, amount, currency],
    ] as const;
  const reservation = (creditLimitId: string, reservingOrganizationId: string, amount: number, status = 'active', currency = 'PLN') =>
    [
      `insert into "credit_limit_reservations" ("id","credit_limit_id","order_id","reserving_organization_id","amount","currency","status","created_at","updated_at")
       values (?, ?, ?, ?, ?, ?, ?, now(), now())`,
      [randomUUID(), creditLimitId, randomUUID(), reservingOrganizationId, amount, currency, status],
    ] as const;
  const topup = (organizationId: string) =>
    [
      `insert into "credit_limit_return_topups" ("id","return_case_id","organization_id","amount","currency","applied_at","resolution","reservation_lowered","limit_raised") values (?, ?, ?, 5, 'PLN', now(), 'credit', 0, 5)`,
      [randomUUID(), randomUUID(), organizationId],
    ] as const;

  it('gives the survivor the loser’s limit when it has none (credit-limit, S+f)', async () => {
    const loserLimit = randomUUID();
    const outcome = await expectComposedOrganizationParticipant(h, {
      moduleId: 'credit_limits',
      key: 'credit-limit',
      action: 'credit_limit.merge_reassign',
      seed: ({ loserId }) => seedRows(h, [limit(loserLimit, loserId, 500)]),
      snapshot: ({ survivorId, loserId }) =>
        mergeSql(h, `select "id", "organization_id" from "credit_limits" where "organization_id" in (?, ?) order by "id"`, [survivorId, loserId]),
      failOn: { table: 'credit_limits', on: 'UPDATE', when: (loserId) => `OLD."organization_id" = '${loserId}'` },
    });
    expect(outcome.moved).toBe(1);
    const [row] = await mergeSql<Array<{ organization_id: string }>>(h, `select "organization_id" from "credit_limits" where "id" = ?`, [loserLimit]);
    expect(row?.organization_id).toBe(outcome.survivorId);
  });

  it('keeps the survivor’s limit and leaves the loser’s on the archived loser', async () => {
    const survivorId = await insertCompanyOrganization(h, 'Survivor');
    const loserId = await insertCompanyOrganization(h, 'Loser');
    const [survivorLimit, loserLimit] = [randomUUID(), randomUUID()];
    await seedRows(h, [limit(survivorLimit, survivorId, 100), limit(loserLimit, loserId, 500)]);
    const participant = composedOrganizationParticipant(h, 'credit_limits', 'credit-limit');
    const preview = await participant.preview({ hostType: 'organization', survivorId, loserId, hostContext: {} });
    expect(preview.counts).toEqual({ 'CreditLimit.organizationId': 0 });
    expect(preview.conflicts.map((conflict) => conflict.code)).toEqual(['CREDIT_LIMIT_MERGE_SURVIVOR_KEPT']);
    expect(
      (await participant.applyBatch({ mergeId: randomUUID(), hostType: 'organization', survivorId, loserId, hostContext: {}, batchSize: 10 })).moved,
    ).toBe(0);
  });

  it('moves the exposure onto the survivor’s limit and warns when it is exceeded (credit-exposure, OQ-8)', async () => {
    const [survivorLimit, loserLimit] = [randomUUID(), randomUUID()];
    const child = randomUUID();
    let warnings: readonly { code: string }[] = [];
    const outcome = await expectComposedOrganizationParticipant(h, {
      moduleId: 'credit_limits',
      key: 'credit-exposure',
      action: 'credit_limit.merge_reassign',
      seed: async ({ survivorId, loserId }) => {
        await seedRows(h, [
          limit(survivorLimit, survivorId, 100),
          limit(loserLimit, loserId, 500),
          reservation(survivorLimit, survivorId, 40),
          reservation(loserLimit, loserId, 80),
          reservation(loserLimit, loserId, 30, 'released'),
          // A descendant drawing on the loser's shared pool: its credit now comes from the survivor's limit.
          reservation(loserLimit, child, 10),
          topup(loserId),
        ]);
        const preview = await composedOrganizationParticipant(h, 'credit_limits', 'credit-exposure').preview({
          hostType: 'organization',
          survivorId,
          loserId,
          hostContext: {},
        });
        warnings = preview.warnings;
      },
      snapshot: ({ survivorId, loserId }) =>
        mergeSql(
          h,
          `select 'reservation' as "t", "id", "credit_limit_id"::text || ':' || "reserving_organization_id"::text as "v"
             from "credit_limit_reservations" where "credit_limit_id" in (?, ?)
           union all select 'topup', "id", "organization_id"::text from "credit_limit_return_topups" where "organization_id" in (?, ?)
           order by 1, 2`,
          [survivorLimit, loserLimit, survivorId, loserId],
        ),
      failOn: { table: 'credit_limit_reservations', on: 'UPDATE', when: () => `OLD."credit_limit_id" = '${loserLimit}'` },
    });
    expect(warnings.map((warning) => warning.code)).toEqual(['CREDIT_LIMIT_MERGE_OVER_LIMIT']);
    expect(outcome.moved).toBe(4);
    const reservations = await mergeSql<Array<{ credit_limit_id: string; reserving_organization_id: string }>>(
      h,
      `select "credit_limit_id", "reserving_organization_id" from "credit_limit_reservations" where "credit_limit_id" in (?, ?)`,
      [survivorLimit, loserLimit],
    );
    expect(reservations.every((row) => row.credit_limit_id === survivorLimit)).toBe(true);
    expect(reservations.filter((row) => row.reserving_organization_id === outcome.loserId)).toEqual([]);
    expect(reservations.filter((row) => row.reserving_organization_id === child)).toHaveLength(1);
    const topups = await mergeSql<Array<{ organization_id: string }>>(
      h,
      `select "organization_id" from "credit_limit_return_topups" where "organization_id" in (?, ?)`,
      [outcome.survivorId, outcome.loserId],
    );
    expect(topups).toEqual([{ organization_id: outcome.survivorId }]);
  });

  describe('with the two limits in different currencies', () => {
    const exposure = () => composedOrganizationParticipant(h, 'credit_limits', 'credit-exposure');
    const held = (creditLimitId: string) =>
      mergeSql<Array<{ status: string }>>(h, `select "status" from "credit_limit_reservations" where "credit_limit_id" = ?`, [creditLimitId]);

    async function pair(status: 'active' | 'released') {
      const survivorId = await insertCompanyOrganization(h, 'Survivor');
      const loserId = await insertCompanyOrganization(h, 'Loser');
      const [survivorLimit, loserLimit] = [randomUUID(), randomUUID()];
      await seedRows(h, [
        limit(survivorLimit, survivorId, 100),
        limit(loserLimit, loserId, 500, 'EUR'),
        reservation(survivorLimit, survivorId, 40),
        reservation(loserLimit, loserId, 80, status, 'EUR'),
      ]);
      const preview = await exposure().preview({ hostType: 'organization', survivorId, loserId, hostContext: {} });
      const apply = () =>
        exposure().applyBatch({ mergeId: randomUUID(), hostType: 'organization', survivorId, loserId, hostContext: {}, batchSize: 10 });
      return { survivorId, loserId, survivorLimit, loserLimit, preview, apply };
    }

    it('refuses the merge while an order is still owed on the duplicate’s limit', async () => {
      const { survivorId, loserId, preview } = await pair('active');
      expect(preview.conflicts).toEqual([
        {
          code: 'CREDIT_LIMIT_MERGE_CURRENCIES_DIFFER',
          resolution: 'unresolvable',
          details: { survivorCurrency: 'PLN', loserCurrency: 'EUR', count: 1 },
        },
      ]);
      expect(preview.warnings).toEqual([]);

      const started = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${survivorId}/merges`,
        cookies: { b2b_session: 'stub-admin-session' },
        payload: { loserId, acknowledgeIrreversible: true },
      });
      expect(started.statusCode, started.body).toBe(409);
      expect(started.json()).toMatchObject({
        error: {
          code: 'RECORD_MERGE_PARTICIPANT_CONFLICT',
          details: { module: 'credit_limits', conflict: 'CREDIT_LIMIT_MERGE_CURRENCIES_DIFFER' },
        },
      });
      const merges = await mergeSql<unknown[]>(h, `select 1 from "record_merges" where "loser_id" = ?`, [loserId]);
      expect(merges).toEqual([]);
    });

    it('stops the step when the order came after the start, and adds no amount to the other limit', async () => {
      const { survivorLimit, loserLimit, apply } = await pair('active');
      await expect(apply()).rejects.toMatchObject({ statusCode: 409, code: 'RECORD_MERGE_PARTICIPANT_CONFLICT' });
      expect([await held(survivorLimit), await held(loserLimit)]).toEqual([[{ status: 'active' }], [{ status: 'active' }]]);
    });

    it('goes ahead once nothing is owed there, and leaves the settled reservation on the duplicate’s limit', async () => {
      const { survivorId, loserId, survivorLimit, loserLimit, preview, apply } = await pair('released');
      expect(preview.conflicts).toEqual([]);
      expect(preview.counts['CreditLimitReservation.reservingOrganizationId']).toBe(1);
      expect([await apply(), await apply()]).toEqual([{ moved: 1 }, { moved: 0 }]);
      // The row names the organization that stays, and keeps the limit it was drawn on.
      const rows = await mergeSql(
        h,
        `select "credit_limit_id", "reserving_organization_id", "currency", "status" from "credit_limit_reservations" where "credit_limit_id" in (?, ?) order by "currency"`,
        [survivorLimit, loserLimit],
      );
      expect(rows).toEqual([
        { credit_limit_id: loserLimit, reserving_organization_id: survivorId, currency: 'EUR', status: 'released' },
        { credit_limit_id: survivorLimit, reserving_organization_id: survivorId, currency: 'PLN', status: 'active' },
      ]);
      // Nothing is left for the merge to move, so its last count finds no remainder.
      const after = await exposure().preview({ hostType: 'organization', survivorId, loserId, hostContext: {} });
      expect(after.counts).toEqual({ 'CreditLimitReservation.reservingOrganizationId': 0, 'CreditLimitReturnTopup.organizationId': 0 });
    });

    it('a debt restored after the merge is owed again on the duplicate’s limit, and can be settled another way', async () => {
      const { survivorId, loserId, survivorLimit, loserLimit, apply } = await pair('active');
      const [drawn] = await mergeSql<Array<{ order_id: string }>>(
        h,
        `select "order_id" from "credit_limit_reservations" where "credit_limit_id" = ?`,
        [loserLimit],
      );
      const owedOrderId = drawn!.order_id;
      const returnCaseId = randomUUID();
      const credit = h.container.resolve<CreditTopupPort>('creditTopupPort');
      const read = h.container.resolve<CreditTopupReadPort>('creditTopupReadPort');
      const inScope = <T>(run: () => Promise<T>) => withSystemScope('test: a return settled around a merge', run);
      const settle = (organizationId: string) =>
        inScope(() => credit.lowerDebtFromReturn({ organizationId, amount: 80, currency: 'EUR', returnCaseId, owedOrderId }));

      // The return ends the debt, the organizations are merged, and then the payout of the return fails.
      expect(await settle(loserId)).toMatchObject({ lowered: '80.00' });
      while ((await apply()).moved > 0);
      await inScope(() => credit.restoreDebtFromReturn({ organizationId: survivorId, returnCaseId, owedOrderId }));

      expect([await held(survivorLimit), await held(loserLimit)]).toEqual([[{ status: 'active' }], [{ status: 'active' }]]);
      expect(await inScope(() => read.owedForOrder(owedOrderId))).toEqual({ amount: '80.00', currency: 'EUR' });
      const shown = await h.app.inject({
        method: 'GET',
        url: `/api/v1/admin/organizations/${survivorId}/credit-limit`,
        cookies: { b2b_session: 'stub-admin-session' },
      });
      expect(shown.statusCode, shown.body).toBe(200);
      expect(shown.json()).toMatchObject({ data: { currency: 'PLN', grantedAmount: 100, availableAmount: 60 } });

      // The case is settled once more: the debt goes down again, still away from the other limit.
      expect(await settle(survivorId)).toMatchObject({ lowered: '80.00' });
      expect(await inScope(() => read.owedForOrder(owedOrderId))).toBeNull();
    });
  });
});
