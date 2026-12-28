import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261224T141309OrganizationsPersonalVatStatus } from '@endora-commerce/mod-organizations/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * The migration that makes existing personal organizations VAT payers, as a new
 * one is provisioned: every personal `vat_exempt` row, except one whose status
 * somebody set. The audit log tells the two apart. Everything runs in a
 * transaction that is rolled back.
 */
describe('organizations — existing personal organizations are charged VAT', () => {
  let db: TestDb;
  let em: EntityManager;

  /** Runs the migration in `direction` and answers what it logged. */
  async function run(direction: 'up' | 'down'): Promise<string[]> {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const migration = new Migration20261224T141309OrganizationsPersonalVatStatus(em.getDriver(), em.config);
      const trx = em.getTransactionContext();
      if (trx) migration.setTransactionContext(trx);
      await migration[direction]();
      for (const query of migration.getQueries()) await em.execute(query as string);
      return warn.mock.calls.map((call) => String(call[0]));
    } finally {
      warn.mockRestore();
    }
  }

  async function organization(over: { personal?: boolean; vatStatus?: string; deleted?: boolean } = {}): Promise<string> {
    const id = randomUUID();
    const personal = over.personal ?? true;
    await em.execute(
      `insert into "organizations"
         ("id","name","tax_id","status","vat_status","is_personal","registered_address","path","deleted_at","created_at","updated_at")
       values (?, ?, ?, 'active', ?, ?, '{"street":"-","city":"-","postalCode":"-","country":"PL"}'::jsonb, ?, ?,
               now() - interval '1 day', now() - interval '1 day')`,
      [
        id,
        `VAT ${id.slice(0, 8)}`,
        personal ? null : id.replaceAll('-', '').toUpperCase(),
        over.vatStatus ?? 'vat_exempt',
        personal,
        `/${id}/`,
        over.deleted ? new Date() : null,
      ],
    );
    return id;
  }

  async function audited(organizationId: string, action: string, before: unknown, after: unknown): Promise<void> {
    await em.execute(
      `insert into "audit_log_entries" ("id","acted_at","action","object_type","object_id","state_before","state_after")
       values (?, now(), ?, 'organization', ?, ?::jsonb, ?::jsonb)`,
      [randomUUID(), action, organizationId, before === null ? null : JSON.stringify(before), JSON.stringify(after)],
    );
  }

  const statusOf = async (id: string): Promise<string> =>
    ((await em.execute(`select "vat_status" from "organizations" where "id" = ?`, [id])) as Array<{ vat_status: string }>)[0]!
      .vat_status;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
    // Rows another file left are not this file's to count.
    await em.execute(`update "organizations" set "vat_status" = 'vat_payer' where "is_personal"`);
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  it('makes a personal organization a VAT payer, a deleted one included', async () => {
    const account = await organization();
    const deleted = await organization({ deleted: true });
    await run('up');
    expect(await statusOf(account)).toBe('vat_payer');
    expect(await statusOf(deleted)).toBe('vat_payer');
  });

  it('leaves companies as they are, and a personal organization under reverse charge', async () => {
    const company = await organization({ personal: false });
    const reverse = await organization({ vatStatus: 'reverse_charge' });
    await run('up');
    expect(await statusOf(company)).toBe('vat_exempt');
    expect(await statusOf(reverse)).toBe('reverse_charge');
  });

  it("does not take the provisioning's own entry for a decision", async () => {
    const id = await organization();
    await audited(id, 'organization.personal.provision', null, {
      status: 'active',
      vatStatus: 'vat_exempt',
      isPersonal: true,
      changedFields: ['isPersonal', 'name', 'vatStatus'],
    });
    await run('up');
    expect(await statusOf(id)).toBe('vat_payer');
  });

  it('does not take a change of something else for a decision', async () => {
    const id = await organization();
    await audited(id, 'organization.admin_patch', {}, { changedFields: ['name'], changedCustomFields: [] });
    // Up to 0.110 the entry held the whole organization, before and after.
    await audited(id, 'organization.admin_patch', { name: 'A', vatStatus: 'vat_exempt' }, { name: 'B', vatStatus: 'vat_exempt' });
    await run('up');
    expect(await statusOf(id)).toBe('vat_payer');
  });

  it.each([
    ['the admin panel', 'organization.admin_patch', { vatStatus: 'vat_payer' }, { vatStatus: 'vat_exempt', changedFields: ['vatStatus'] }],
    ['an integration', 'organization.update', { vatStatus: 'vat_payer' }, { vatStatus: 'vat_exempt', changedFields: ['name', 'vatStatus'] }],
    ['a release up to 0.110', 'organization.admin_patch', { name: 'A', vatStatus: 'vat_payer' }, { name: 'A', vatStatus: 'vat_exempt' }],
  ])('leaves an organization whose status was set through %s', async (_who, action, before, after) => {
    const id = await organization();
    await audited(id, action, before, after);
    await run('up');
    expect(await statusOf(id)).toBe('vat_exempt');
  });

  it('logs how many it changed and how many it left', async () => {
    await organization();
    await organization();
    // A deleted account counts in neither number.
    await organization({ deleted: true });
    for (const kept of [await organization(), await organization({ deleted: true })]) {
      await audited(kept, 'organization.admin_patch', { vatStatus: 'vat_payer' }, { vatStatus: 'vat_exempt', changedFields: ['vatStatus'] });
    }
    const logged = await run('up');
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('2 personal organization(s) changed from vat_exempt to vat_payer');
    expect(logged[0]).toContain('1 left vat_exempt');
  });

  it('changes nothing the second time, and nothing on the way down', async () => {
    const id = await organization();
    await run('up');
    const digest = async (): Promise<unknown> =>
      em.execute(`select md5(string_agg(o::text, '|' order by o."id")) as "md5" from "organizations" o`);
    const after = await digest();
    await run('up');
    expect(await digest()).toEqual(after);
    await run('down');
    expect(await digest()).toEqual(after);
    expect(await statusOf(id)).toBe('vat_payer');
  });
});
