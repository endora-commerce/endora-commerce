import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { effectiveState, SalesChannel } from '@endora-commerce/platform/kernel';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import {
  FORMS_ADMIN,
  acceptedEntryCount,
  auditRows,
  deleteForms,
  insertFormEntry,
  publishEntriesForm,
  readEntryRow,
  type PublishedForm,
} from '../../helpers/seed-forms.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import {
  runFormsMaintenanceJob,
  type FormsMaintenanceJobDeps,
} from '../../../../packages/modules/forms/src/backend/workers/forms-maintenance-worker.js';

const AXES: readonly OffStateAxis[] = ['deactivated', 'platform-unavailable'];
const YEAR = 365 * 24 * 60 * 60 * 1000;

interface SweepHandle {
  handle(): { anonymizationSweepWorker: { sweep(now?: Date): Promise<number> } };
}

/**
 * FR-047 — an anonymised customer account's entries are erased (`specs/170-forms-module/` research
 * R-17, contracts/events-and-webhook.md §3, T120; OQ-1: at **anonymisation**, never at the
 * reversible soft delete).
 *
 * The `customers` retention sweep anonymises an account; `customer_accounts` announces it with
 * `customer_account.anonymized.v1` in a bus scope the sweep awaits; `forms` erases the account's
 * attributed entries and their notes within that step. Entries are matched by attribution only —
 * an anonymous entry carrying the same e-mail is **not** touched (documented for the operator).
 * While `forms` is off its subscriber misses the event, and the platform's daily run of the module's
 * erasure pass (issue #3915) does the work: every attributed account that is anonymised, or that no
 * longer resolves, loses its entries. The module's own tick does nothing until it is back, and is
 * then the same pass.
 *
 * The sweep is the composed one, driven in the system scope the way a scheduler would run it.
 */
describe('forms — erasure of an anonymised customer account (FR-047)', () => {
  let h: BackendServerHandle;
  const RUN = randomUUID().slice(0, 8);
  const created: string[] = [];
  const accounts: string[] = [];
  let channelId: string;
  let organizationId: string;
  let form: PublishedForm;

  const sweep = (): Promise<number> =>
    withSystemScope('forms anonymisation test: run the customers retention sweep', () =>
      (h.container.resolve('customers') as SweepHandle).handle().anonymizationSweepWorker.sweep(new Date()),
    );

  const tick = (): Promise<void> => {
    const deps = h.container.resolve('formsMaintenanceDeps') as FormsMaintenanceJobDeps;
    return runWithoutTenantContext(() => runFormsMaintenanceJob(deps, new Date()));
  };

  /** What the platform's daily job does, whatever is off. */
  const dailyRun = (): Promise<void> =>
    runWithoutTenantContext(() => h.container.resolve<{ runWhileOff(): Promise<void> }>('erasurePassRegistry').runWhileOff());

  /** A customer account, soft-deleted long enough ago for the sweep to anonymise it when `due`. */
  async function account(label: string, due: boolean): Promise<{ id: string; email: string }> {
    const email = `${label}-${RUN}@forms-erasure.test`;
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      email,
      passwordHash: 'x'.repeat(60),
      firstName: 'Erasure',
      lastName: label,
      emailVerifiedAt: new Date(),
      deletedAt: due ? new Date(Date.now() - 3 * YEAR) : null,
    } as never);
    await em.persist(row).flush();
    accounts.push(row.id);
    return { id: row.id, email };
  }

  async function softDelete(id: string): Promise<void> {
    await h
      .em()
      .getConnection()
      .execute(`update "customer_accounts" set "deleted_at" = ? where "id" = ?`, [new Date(Date.now() - 3 * YEAR), id]);
  }

  const entryOf = (owner: string | null, email: string) =>
    insertFormEntry(h, {
      form,
      salesChannelId: channelId,
      submittedAt: new Date(),
      answers: { name: `erasure-${RUN}` },
      submitterEmail: email,
      owner: owner === null ? null : { customerAccountId: owner, organizationId },
    });

  async function noteCount(entryId: string): Promise<number> {
    return withSystemScope('forms anonymisation test: count the notes of an entry', async () => {
      const rows = (await h
        .em()
        .getConnection()
        .execute(`select count(*)::int as "n" from "form_entry_notes" where "entry_id" = ?`, [entryId])) as Array<{ n: number }>;
      return rows[0]!.n;
    });
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = (await h.em().fork().findOneOrFail(SalesChannel, { code: 'default' })).id;
    organizationId = await seedCrmOrganization(h.em(), `forms-erasure-${RUN}`);
    form = await publishEntriesForm(h, `Erasure ${RUN}`);
    created.push(form.detail.id);
  }, 90_000);

  afterAll(async () => {
    if (h) {
      await deleteForms(h, created);
      if (accounts.length > 0) {
        await h
          .em()
          .getConnection()
          .execute(`delete from "customer_accounts" where "id" = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
      }
    }
    await teardownBackendServer(h);
  });

  it('erases the anonymised account’s entries and notes in the same sweep; anonymous ones with its e-mail and another account’s stay', async () => {
    const doomed = await account('doomed', true);
    const other = await account('other', false);
    const attributed = await entryOf(doomed.id, doomed.email);
    const secondAttributed = await entryOf(doomed.id, 'someone-else@forms-erasure.test');
    const anonymousSameEmail = await entryOf(null, doomed.email);
    const othersEntry = await entryOf(other.id, other.email);
    const noted = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/forms/entries/${attributed}/notes`,
      cookies: FORMS_ADMIN,
      payload: { body: 'Called back' },
    });
    expect(noted.statusCode, noted.body).toBe(201);
    const countBefore = await acceptedEntryCount(h, form.detail.id);

    expect(await sweep()).toBeGreaterThanOrEqual(1);

    expect(await readEntryRow(h, attributed)).toBeUndefined();
    expect(await readEntryRow(h, secondAttributed)).toBeUndefined();
    expect(await noteCount(attributed)).toBe(0);
    expect(await readEntryRow(h, anonymousSameEmail)).toBeDefined();
    expect(await readEntryRow(h, othersEntry)).toBeDefined();
    expect(await acceptedEntryCount(h, form.detail.id)).toBe(countBefore - 2);

    const audit = await auditRows(h, { action: 'forms.entries.erase_for_account', objectId: doomed.id });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.stateAfter).toMatchObject({ deleted: 2 });
    expect(JSON.stringify(audit[0])).not.toContain(doomed.email);
  });

  it('keeps the entries of an account that is only soft-deleted (OQ-1: restorable, so not erased)', async () => {
    const pending = await account('pending', false);
    await h
      .em()
      .getConnection()
      .execute(`update "customer_accounts" set "deleted_at" = now() where "id" = ?`, [pending.id]);
    const kept = await entryOf(pending.id, pending.email);
    await sweep();
    await tick();
    expect(await readEntryRow(h, kept)).toBeDefined();
  });

  it.each(AXES)(
    'with Forms off (%s) the entries stay through the sweep; the first tick after its return erases them',
    async (axis) => {
      const missed = await account(`missed-${axis}`, false);
      const entry = await entryOf(missed.id, missed.email);
      await softDelete(missed.id);

      await withModuleOff('forms', axis, async () => {
        expect(await sweep()).toBeGreaterThanOrEqual(1);
        await tick();
        expect(await readEntryRow(h, entry)).toBeDefined();
      });
      const anonymised = (await h
        .em()
        .getConnection()
        .execute(`select "anonymized_at" from "customer_accounts" where "id" = ?`, [missed.id])) as Array<{
        anonymized_at: Date | null;
      }>;
      expect(anonymised[0]!.anonymized_at).not.toBeNull();
      expect(await readEntryRow(h, entry)).toBeDefined();

      await tick();
      expect(await readEntryRow(h, entry)).toBeUndefined();
    },
  );

  it('with Forms off, the daily run erases the anonymised account’s entries and touches nothing else (#3915)', async () => {
    const missed = await account('missed-daily', false);
    const live = await account('live-daily', false);
    const pending = await account('pending-daily', false);
    const entry = await entryOf(missed.id, missed.email);
    const kept = [await entryOf(live.id, live.email), await entryOf(pending.id, pending.email), await entryOf(null, missed.email)];
    await softDelete(missed.id);

    await withModuleOff('forms', 'deactivated', async () => {
      await sweep();
      await h
        .em()
        .getConnection()
        .execute(`update "customer_accounts" set "deleted_at" = now() where "id" = ?`, [pending.id]);
      expect(await readEntryRow(h, entry)).toBeDefined();
      const countBefore = await acceptedEntryCount(h, form.detail.id);
      await dailyRun();
      expect(await readEntryRow(h, entry)).toBeUndefined();
      for (const id of kept) expect(await readEntryRow(h, id)).toBeDefined();
      expect(await acceptedEntryCount(h, form.detail.id)).toBe(countBefore - 1);
    });
    expect(await auditRows(h, { action: 'forms.entries.erase_for_account', objectId: missed.id })).toHaveLength(1);
  });

  it('the daily run erases with Forms disabled by the deployment too, read from its registration', async () => {
    const baseline = registryCache.enabledIds();
    const deactivated = baseline.filter((id) => registryCache.activationValue(id) === false);
    const sql = (statement: string, params: unknown[] = []): Promise<unknown> => h.em().getConnection().execute(statement, params);
    const before = (await sql(`select "module_id", "state" from "module_registrations"`)) as Array<{ module_id: string; state: string }>;
    const seeded = baseline.filter((id) => !before.some((row) => row.module_id === id));
    const vanished = await entryOf(randomUUID(), `disabled-${RUN}@forms-erasure.test`);
    const live = await account('live-disabled', false);
    const kept = await entryOf(live.id, live.email);
    try {
      for (const id of seeded) {
        await sql(
          `insert into "module_registrations" ("module_id", "state", "version", "installed_at", "last_state_change_at") values (?, 'installed', '1.0.0', now(), now())`,
          [id],
        );
      }
      await sql(`update "module_registrations" set "state" = 'disabled' where "module_id" = 'forms'`);
      await runWithoutTenantContext(() => registryCache.refreshFromDb(() => h.em().fork()));
      expect(effectiveState.isPresent('forms')).toBe(false);
      await dailyRun();
      expect(await readEntryRow(h, vanished)).toBeUndefined();
      expect(await readEntryRow(h, kept)).toBeDefined();
    } finally {
      const state = before.find((row) => row.module_id === 'forms')?.state;
      if (state !== undefined) await sql(`update "module_registrations" set "state" = ? where "module_id" = 'forms'`, [state]);
      for (const id of seeded) await sql(`delete from "module_registrations" where "module_id" = ?`, [id]);
      registryCache.__setEnabledForTesting(baseline, { deactivated });
    }
  });

  it('with every module on, the daily run leaves the work to the module’s own tick', async () => {
    const vanished = await entryOf(randomUUID(), `on-${RUN}@forms-erasure.test`);
    await dailyRun();
    expect(await readEntryRow(h, vanished)).toBeDefined();
    await tick();
    expect(await readEntryRow(h, vanished)).toBeUndefined();
  });

  it('goes on to the next account when one account’s erasure fails', async () => {
    const owners = [randomUUID(), randomUUID()].sort();
    const entries = [await entryOf(owners[0]!, `f1-${RUN}@forms-erasure.test`), await entryOf(owners[1]!, `f2-${RUN}@forms-erasure.test`)];
    const bus = h.container.resolve<{ run(command: { objectId?: string }): Promise<unknown> }>('commandBus');
    const run = bus.run.bind(bus);
    const failing = vi.spyOn(bus, 'run').mockImplementation(async (command) => {
      if (command.objectId === owners[0]) throw new Error('locked');
      return run(command);
    });
    try {
      await tick();
    } finally {
      failing.mockRestore();
    }
    expect(await readEntryRow(h, entries[0]!)).toBeDefined();
    expect(await readEntryRow(h, entries[1]!)).toBeUndefined();
    await tick();
    expect(await readEntryRow(h, entries[0]!)).toBeUndefined();
  });

  it('finishing an earlier scrub (#923) does not erase the subject again: no announcement, no second erasure', async () => {
    // A subject an earlier release anonymised, whose entries that release's
    // sweep already erased; its personal organisation still holds a legal name.
    const scrubbedAt = new Date(Date.now() - 2 * YEAR);
    const em = h.em().fork();
    const id = randomUUID();
    const org = em.create(Organization, {
      name: 'Deleted customer',
      legalName: `Erasure ${RUN} Handel`,
      taxId: null, // a personal organization has no tax ID (specs/177-tax-id-scope/)
      personalAccountId: id,
      status: 'active',
      vatStatus: 'vat_exempt',
      isPersonal: true,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
      deletedAt: scrubbedAt,
    } as never);
    await em.persist(org).flush();
    const row = em.create(CustomerAccount, {
      id,
      organizationId: org.id,
      email: `deleted+${id}@anonymized.invalid`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Deleted customer',
      lastName: 'Deleted customer',
      deletedAt: scrubbedAt,
      anonymizedAt: scrubbedAt,
    } as never);
    await em.persist(row).flush();
    accounts.push(id);
    // An entry still attributed to it: the subscriber would erase it if the
    // finish announced the account again. (The maintenance tick reconciles it;
    // this case does not run the tick.)
    const entry = await entryOf(id, `residual-${RUN}@forms-erasure.test`);

    expect(await sweep()).toBeGreaterThanOrEqual(1);

    expect(await readEntryRow(h, entry)).toBeDefined();
    const finished = await h.em().fork().findOneOrFail(Organization, { id: org.id }, { filters: false });
    expect(finished.legalName ?? null).toBeNull();
    expect(await auditRows(h, { action: 'forms.entries.erase_for_account', objectId: id })).toEqual([]);
  });

  it('reconciles the entries of an account that no longer resolves', async () => {
    const vanished = randomUUID();
    const entry = await entryOf(vanished, `vanished-${RUN}@forms-erasure.test`);
    const live = await account('live', false);
    const liveEntry = await entryOf(live.id, live.email);

    await tick();

    expect(await readEntryRow(h, entry)).toBeUndefined();
    expect(await readEntryRow(h, liveEntry)).toBeDefined();
  });
});
