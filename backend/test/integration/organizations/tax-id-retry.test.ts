import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrganizationCommandPort, VatValidationResult, VatValidator } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { Organization } from '../../helpers/package-entities.js';
import { fakeNip } from '../../helpers/fake-registry-clients.js';
import { registeredOrganizationId } from '../../helpers/approve-registered-organization.js';
import {
  REGISTER_URL,
  REGISTRY_LOOKUP_SETTINGS,
  configureGusCredential,
  enableRegistryLookup,
  flushRegistryLookupRedis,
  lookup,
  registrationBody,
  registryFakes,
  resetRegistryLookup,
  setRegistrySetting,
} from '../../helpers/registry-lookup.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ViesClient } from '../../../../packages/modules/organizations/src/backend/integrations/vies-client.js';
import {
  TAX_ID_RETRY_DELAYS_MS,
  TAX_ID_RETRY_LEASE_MS,
  TAX_ID_RETRY_MAX_ATTEMPTS,
  TAX_ID_RETRY_UNAVAILABLE_DELAY_MS,
} from '../../../../packages/modules/organizations/src/backend/registry-lookup/retry-schedule.js';
import {
  TaxIdRetryService,
  type TaxIdRetryRun,
  type TaxIdRetryServiceDeps,
} from '../../../../packages/modules/organizations/src/backend/services/tax-id-retry-service.js';

/**
 * Issue #1878 — a tax-ID lookup the registry did not answer is repeated by
 * itself. No case opens a socket: the registries are fakes, and the one that
 * runs the real VIES client gives it a `fetch` of its own.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const RESOLVED = 'organization.tax_id_validation.resolved.v1';
const answer = (outcome: VatValidationResult['outcome'], errorKind: string | null = null): VatValidationResult => ({
  outcome,
  legalName: outcome === 'validated' ? 'Registry Name' : null,
  address: null,
  errorKind,
});
const unanswered = answer('deferred', 'network_timeout');

describe('organizations — a tax-ID lookup without an answer is repeated (#1878)', () => {
  let h: BackendServerHandle;
  let resolved: Array<{ organizationId: string; outcome: string }>;
  let now: Date;
  const mine: string[] = [];

  type Cradle = {
    commandBus: TaxIdRetryServiceDeps['commandBus'];
    organizationCommandPort: OrganizationCommandPort;
  };
  const cradle = () => h.container.cradle as unknown as Cradle;
  const asSystem = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('test: tax-ID retry', fn);

  beforeAll(async () => {
    process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] ??= randomBytes(32).toString('base64');
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });
  beforeEach(async () => {
    now = new Date();
    resolved = [];
    mine.length = 0;
    // What an earlier file left waiting, one by one: a run takes whatever is due, and here only this test's rows are.
    const left = await h.em().getConnection().execute<Array<{ id: string }>>(`select "id" from "organizations" where "tax_id_retry_at" is not null`);
    await stop(left.map((row) => row.id));
  });
  // What a test left waiting would be due in the next one.
  afterEach(() => stop(mine));
  async function stop(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      await h.em().getConnection().execute(`update "organizations" set "tax_id_retry_at" = null where "id" = ?`, [id]);
    }
  }

  const fake = (validate: VatValidator['validate'], provider: 'vies' | 'mf_pl' = 'vies') => ({ provider, validate: vi.fn(validate) });

  function service(over: Partial<TaxIdRetryServiceDeps> & { vies?: object; mfPl?: object } = {}): TaxIdRetryService {
    const { vies = fake(async () => unanswered), mfPl = fake(async () => unanswered, 'mf_pl'), ...rest } = over;
    return new TaxIdRetryService({
      emFactory: () => h.em(),
      commandBus: cradle().commandBus,
      clients: () => ({ vies: vies as VatValidator, mfPl: mfPl as VatValidator }),
      readPlSources: async () => 'gus_mf',
      budgets: { consumeRetryBudget: async () => ({ ok: true }), budgetWindowEnd: () => new Date(now.getTime() + HOUR) },
      events: { emit: (name: string, payload: unknown) => void (name === RESOLVED && resolved.push(payload as never)) } as never,
      log: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never,
      now: () => now,
      pause: async () => undefined,
      ...rest,
    });
  }
  const run = (s: TaxIdRetryService): Promise<TaxIdRetryRun> => asSystem(() => s.runDue());

  let next = 100_000_000;
  /** An Organization whose lookup went unanswered and is due now. */
  async function waiting(over: Record<string, unknown> = {}): Promise<string> {
    const em = h.em();
    const org = em.create(Organization, {
      name: `Retry ${randomUUID().slice(0, 8)}`,
      taxId: `DE${(next += 1)}`,
      status: 'pending_verification',
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'Straße 1', city: 'Berlin', postalCode: '10115', country: 'DE' },
      vatValidatedAt: now,
      vatValidationProvider: 'vies',
      vatValidationOutcome: 'deferred',
      taxIdRetryAt: new Date(now.getTime() - 1000),
      taxIdRetrySince: now,
      ...over,
    } as never) as Organization;
    await em.persist(org).flush();
    mine.push(org.id);
    return org.id;
  }
  const read = (id: string): Promise<Organization> => h.em().findOneOrFail(Organization, { id });
  const rows = (organizationId: string) =>
    h.em().getConnection().execute<Array<{ origin: string; outcome: string; error_kind: string | null; requested_by_admin_user_id: string | null }>>(
      `select "origin", "outcome", "error_kind", "requested_by_admin_user_id" from "organization_tax_id_validations" where "organization_id" = ?`,
      [organizationId],
    );
  const minutesFromNow = (at: Date | null | undefined): number | null => (at ? Math.round((at.getTime() - Date.now()) / MINUTE) : null);

  it('stores the answer, ends the schedule and has the moderation policy asked again', async () => {
    const id = await waiting();
    expect(await run(service({ vies: fake(async () => answer('validated')) }))).toEqual({
      answered: 1, unanswered: 0, postponed: 0, dropped: 0,
    });
    const org = await read(id);
    expect(org).toMatchObject({ vatValidationOutcome: 'validated', taxIdRetryAt: undefined, taxIdRetrySince: undefined });
    // The registry's name is not written: nobody asked for it.
    expect(org.legalName ?? null).toBeNull();
    expect((await rows(id)).map((r) => [r.origin, r.outcome, r.requested_by_admin_user_id])).toEqual([['retry', 'validated', null]]);
    expect(resolved).toEqual([expect.objectContaining({ organizationId: id, outcome: 'validated' })]);
  });

  it('takes "not registered" for an answer', async () => {
    const id = await waiting();
    await run(service({ vies: fake(async () => answer('failed', 'not_found')) }));
    expect(await read(id)).toMatchObject({ vatValidationOutcome: 'failed', taxIdRetryAt: undefined, taxIdRetrySince: undefined });
    expect(resolved).toHaveLength(1);
  });

  it('waits longer after each attempt, gives up after the last, and leaves the version alone', async () => {
    const id = await waiting();
    const { version } = await read(id);
    for (let attempt = 1; attempt <= TAX_ID_RETRY_MAX_ATTEMPTS; attempt += 1) {
      await h.em().getConnection().execute(`update "organizations" set "tax_id_retry_at" = ? where "id" = ?`, [now, id]);
      expect(await run(service())).toMatchObject({ unanswered: 1 });
      const org = await read(id);
      expect(org.taxIdRetryAttempts).toBe(attempt);
      const delay = TAX_ID_RETRY_DELAYS_MS[attempt];
      expect(minutesFromNow(org.taxIdRetryAt)).toBe(delay === undefined ? null : delay / MINUTE);
      expect(org.version).toBe(version);
    }
    expect((await read(id)).taxIdRetrySince).toBeInstanceOf(Date);
    expect(await rows(id)).toHaveLength(TAX_ID_RETRY_MAX_ATTEMPTS);
    expect(await asSystem(() => service().hasDue())).toBe(false);
    expect(resolved).toEqual([]);
  });

  it('asks each Organization once when two workers run at the same time', async () => {
    const ids = await Promise.all(Array.from({ length: 8 }, () => waiting()));
    const slow = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return answer('validated');
    };
    const vies = fake(slow);
    const [a, b] = await Promise.all([run(service({ vies })), run(service({ vies }))]);
    expect(a.answered + b.answered).toBe(8);
    expect(Math.min(a.answered, b.answered)).toBeGreaterThan(0);
    expect(vies.validate).toHaveBeenCalledTimes(8);
    for (const id of ids) expect(await rows(id)).toHaveLength(1);
  });

  it('stores one answer when a worker lost its Organization to another while it waited', async () => {
    const id = await waiting();
    let release!: (value: VatValidationResult) => void;
    const first = fake(() => new Promise((resolve) => (release = resolve)));
    const slow = run(service({ vies: first }));
    await vi.waitFor(() => expect(first.validate).toHaveBeenCalled());
    // The first worker's hold has run out, so the second one takes the Organization.
    const later = new Date(now.getTime() + TAX_ID_RETRY_LEASE_MS + 1000);
    await run(service({ now: () => later, vies: fake(async () => answer('validated')) }));
    release(answer('failed', 'not_found'));
    expect(await slow).toMatchObject({ dropped: 1 });
    expect((await read(id)).vatValidationOutcome).toBe('validated');
    expect(await rows(id)).toHaveLength(1);
    expect(resolved).toHaveLength(1);
  });

  it('counts a registry that answers after the time limit as one that did not answer', async () => {
    const id = await waiting();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    let late: (() => void) | undefined;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      if (url.endsWith('check-status')) return Response.json({ countries: [{ countryCode: 'DE', availability: 'Available' }] });
      return new Promise<Response>((resolve, reject) => {
        late = () => resolve(Response.json({ valid: true, name: 'Late GmbH' }));
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    }) as unknown as typeof fetch;
    const client = new ViesClient({ fetchImpl });
    const waits: number[] = [];
    const vies = {
      provider: 'vies' as const,
      unavailableCountries: () => client.unavailableCountries(),
      validate: (input: Parameters<ViesClient['validate']>[0]) => {
        waits.push(input.timeoutMs!);
        // The same path in milliseconds instead of the ten seconds asked for.
        return client.validate({ ...input, timeoutMs: 20 });
      },
    };
    expect(await run(service({ vies }))).toMatchObject({ unanswered: 1 });
    late!();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(waits).toEqual([10_000]);
    expect(await read(id)).toMatchObject({ vatValidationOutcome: 'deferred', taxIdRetryAttempts: 1 });
    expect((await rows(id)).map((r) => [r.outcome, r.error_kind])).toEqual([['deferred', 'network_timeout']]);
    vi.restoreAllMocks();
  });

  it('uses no attempt, and does not ask, while VIES reports the country as unavailable', async () => {
    const id = await waiting();
    const other = await waiting({ taxId: `FR${(next += 1)}40`.slice(0, 13), registeredAddress: { street: 'Rue 1', city: 'Paris', postalCode: '75001', country: 'FR' } });
    const unavailableCountries = vi.fn(async () => new Set(['DE']));
    const vies = { ...fake(async () => answer('validated')), unavailableCountries };
    expect(await run(service({ vies }))).toEqual({ answered: 1, unanswered: 0, postponed: 1, dropped: 0 });
    expect(unavailableCountries).toHaveBeenCalledTimes(1);
    const org = await read(id);
    expect(org.taxIdRetryAttempts).toBe(0);
    expect(org.taxIdRetryAt?.getTime()).toBe(now.getTime() + TAX_ID_RETRY_UNAVAILABLE_DELAY_MS);
    expect(await rows(id)).toEqual([]);
    expect((await read(other)).vatValidationOutcome).toBe('validated');
  });

  it('uses no attempt when the budget is spent or the White List says its daily limit is', async () => {
    const until = new Date(now.getTime() + 20 * MINUTE);
    const budgets = { consumeRetryBudget: async () => ({ ok: false as const, until }), budgetWindowEnd: () => until };
    const german = await waiting();
    const vies = fake(async () => unanswered);
    expect(await run(service({ vies, budgets }))).toMatchObject({ postponed: 1 });
    expect(vies.validate).not.toHaveBeenCalled();
    expect(await read(german)).toMatchObject({ taxIdRetryAttempts: 0, taxIdRetryAt: until });

    const polish = await waiting({ taxId: 'PL5260250995' });
    const mfPl = fake(async () => answer('deferred', 'rate_limited'), 'mf_pl');
    expect(await run(service({ mfPl }))).toMatchObject({ postponed: 1 });
    expect((await read(polish)).taxIdRetryAt?.getTime()).toBe(now.getTime() + HOUR);
    expect(await rows(polish)).toEqual([]);
  });

  it('schedules nothing more than 72 hours after the first lookup', async () => {
    const id = await waiting({ taxIdRetrySince: new Date(now.getTime() - 72 * HOUR) });
    const vies = { ...fake(async () => unanswered), unavailableCountries: async () => new Set(['DE']) };
    await run(service({ vies }));
    const org = await read(id);
    expect(org.taxIdRetryAt ?? null).toBeNull();
    expect(org.taxIdRetrySince).toBeInstanceOf(Date);
  });

  it('asks nothing once the 72 hours have passed, however the Organization came to wait that long', async () => {
    // The module or the worker was off for a week.
    const id = await waiting({ taxIdRetrySince: new Date(now.getTime() - 7 * 24 * HOUR), taxIdRetryAttempts: 1 });
    const vies = fake(async () => answer('validated'));
    expect(await run(service({ vies }))).toEqual({ answered: 0, unanswered: 0, postponed: 0, dropped: 0 });
    expect(vies.validate).not.toHaveBeenCalled();
    expect(await read(id)).toMatchObject({ vatValidationOutcome: 'deferred', taxIdRetryAt: undefined, taxIdRetryAttempts: 1 });
    // It stays on the record, so the panel says that the attempts have ended.
    expect((await read(id)).taxIdRetrySince).toBeInstanceOf(Date);
    expect(resolved).toEqual([]);
  });

  it('takes an Organization whose attempt fails again when its hold runs out, until the 72 hours have passed', async () => {
    const id = await waiting();
    const vies = fake(async () => {
      throw new Error('the client broke');
    });
    const at = (ms: number) => run(service({ vies, now: () => new Date(now.getTime() + ms) }));
    await at(0);
    await at(TAX_ID_RETRY_LEASE_MS + 1000);
    expect(vies.validate).toHaveBeenCalledTimes(2);
    expect((await read(id)).taxIdRetryAttempts).toBe(0);
    await at(72 * HOUR + 1000);
    expect(vies.validate).toHaveBeenCalledTimes(2);
    expect((await read(id)).taxIdRetryAt ?? null).toBeNull();
  });

  it.each(['vies_ms_unavailable', 'vies_service_unavailable', 'vies_ms_max_concurrent_req', 'vies_global_max_concurrent_req'])(
    'uses no attempt when VIES answers %s for the number itself',
    async (errorKind) => {
      const id = await waiting();
      expect(await run(service({ vies: fake(async () => answer('deferred', errorKind)) }))).toMatchObject({ postponed: 1 });
      const org = await read(id);
      expect(org.taxIdRetryAttempts).toBe(0);
      expect(org.taxIdRetryAt?.getTime()).toBe(now.getTime() + TAX_ID_RETRY_UNAVAILABLE_DELAY_MS);
      expect(await rows(id)).toEqual([]);
    },
  );

  describe('the setting for Polish sources', () => {
    const POLISH = 'PL5260599999'; // the harness's White List does not answer for it
    afterEach(async () => {
      await resetRegistryLookup(h);
      await flushRegistryLookupRedis(h);
    });

    it('does not ask the White List while it is GUS only, and still asks VIES', async () => {
      const polish = await waiting({ taxId: `PL${fakeNip(43_200_000, '4')}` });
      const german = await waiting();
      const mfPl = fake(async () => answer('validated'), 'mf_pl');
      const vies = fake(async () => answer('validated'));
      expect(await run(service({ mfPl, vies, readPlSources: async () => 'gus' }))).toMatchObject({ answered: 1, dropped: 1 });
      expect(mfPl.validate).not.toHaveBeenCalled();
      expect(await read(polish)).toMatchObject({ vatValidationOutcome: 'deferred', taxIdRetryAt: undefined, taxIdRetrySince: undefined });
      expect((await read(german)).vatValidationOutcome).toBe('validated');
    });

    it.each([['gus', false], ['gus_mf', true], ['mf', true]] as const)(
      'under `%s`, "Validate now" without an answer schedules an attempt: %s',
      async (mode, scheduled) => {
        await setRegistrySetting(h, REGISTRY_LOOKUP_SETTINGS.plSources, mode);
        const id = await waiting({ taxId: POLISH, taxIdRetryAt: null, taxIdRetrySince: null });
        const res = await h.app.inject({
          method: 'POST', url: `/api/v1/admin/organizations/${id}/vat-validations`, cookies: { b2b_session: 'stub-admin-session' }, payload: {},
        });
        expect(res.json()).toMatchObject({ outcome: 'deferred', provider: 'mf_pl' });
        expect((await read(id)).taxIdRetryAt instanceof Date).toBe(scheduled);
        // The number is the same in every case, and unique.
        await h.em().getConnection().execute(`delete from "organization_tax_id_validations" where "organization_id" = ?`, [id]);
        await h.em().getConnection().execute(`delete from "organizations" where "id" = ?`, [id]);
      },
    );

    it.each([['gus', false], ['gus_mf', true]] as const)(
      'under `%s`, a registration whose lookup was not answered schedules an attempt: %s',
      async (mode, scheduled) => {
        await configureGusCredential(h);
        await enableRegistryLookup(h, mode);
        const fakes = registryFakes(h);
        fakes.gusPl.force('unavailable');
        fakes.mfPl.force('unavailable');
        const taxId = fakeNip(43_100_000 + mode.length * 7, '6');
        const lookupId = (await lookup(h, taxId)).json().data.lookupId as string;
        const body = registrationBody(taxId, { registryLookupId: lookupId });
        const res = await h.app.inject({ method: 'POST', url: REGISTER_URL, payload: body });
        fakes.gusPl.reset();
        fakes.mfPl.reset();
        expect(res.statusCode, res.body).toBe(202);
        const id = await registeredOrganizationId(h, (body['firstUser'] as { email: string }).email);
        mine.push(id);
        const org = await read(id);
        expect(org.vatValidationOutcome).toBe('deferred');
        expect(org.taxIdRetryAt instanceof Date).toBe(scheduled);
        if (scheduled) expect(minutesFromNow(org.taxIdRetryAt)).toBe(TAX_ID_RETRY_DELAYS_MS[0] / MINUTE);
      },
    );
  });

  it('keeps the attempts when the moderation policy approves the Organization by itself', async () => {
    const id = await waiting();
    const at = (await read(id)).taxIdRetryAt;
    const MODE = 'organizations.moderation.mode';
    await setRegistrySetting(h, MODE, 'auto');
    try {
      h.eventBus.emit('organization.registered.v1' as never, { eventId: randomUUID(), occurredAt: new Date().toISOString(), organizationId: id } as never);
      await expect.poll(async () => (await read(id)).status).toBe('active');
    } finally {
      await setRegistrySetting(h, MODE, 'manual');
    }
    expect(await read(id)).toMatchObject({ taxIdRetryAt: at, taxIdRetrySince: expect.any(Date) });
  });

  it('keeps the attempts when an integration updates the Organization', async () => {
    const id = await waiting();
    const at = (await read(id)).taxIdRetryAt;
    await asSystem(() => cradle().organizationCommandPort.update(id, { name: 'Renamed GmbH' }));
    expect(await read(id)).toMatchObject({ name: 'Renamed GmbH', taxIdRetryAt: at, taxIdRetrySince: expect.any(Date) });
  });

  it('ends the schedule of the old number when an integration corrects the tax ID, and drops its answer', async () => {
    const id = await waiting();
    let release!: (value: VatValidationResult) => void;
    const vies = fake(() => new Promise((resolve) => (release = resolve)));
    const running = run(service({ vies }));
    await vi.waitFor(() => expect(vies.validate).toHaveBeenCalled());

    const taxId = `DE${(next += 1)}`;
    await asSystem(() => cradle().organizationCommandPort.changeTaxId(id, { taxId }));
    release(answer('validated'));
    expect(await running).toMatchObject({ dropped: 1 });

    // As the correction leaves it: nothing recorded for the new number, and nothing due.
    expect(await read(id)).toMatchObject({ taxId, vatValidationOutcome: undefined, taxIdRetryAt: undefined, taxIdRetrySince: undefined });
    expect(await rows(id)).toEqual([]);
    expect(await asSystem(() => service().hasDue())).toBe(false);
  });

  describe('an operator decides while an answer is under way', () => {
    const admin = (method: 'POST' | 'PATCH', url: string, payload: object) =>
      h.app.inject({ method, url: `/api/v1/admin/organizations/${url}`, cookies: { b2b_session: 'stub-admin-session' }, payload });

    it('ends the attempts when the operator blocks the Organization', async () => {
      const id = await waiting({ status: 'active' });
      const res = await admin('POST', `${id}/block`, { expectedVersion: (await read(id)).version, reason: 'Unpaid invoices' });
      expect(res.statusCode, res.body).toBeLessThan(300);
      expect(await read(id)).toMatchObject({ status: 'blocked', taxIdRetryAt: undefined, taxIdRetrySince: undefined });
    });

    it.each([
      ['approves it', async (id: string, version: number) => admin('POST', `${id}/approve`, { expectedVersion: version }), 'active'],
      ['rejects it', async (id: string, version: number) => admin('POST', `${id}/reject`, { expectedVersion: version, reason: 'Not a company' }), 'rejected'],
      ['edits it', async (id: string) => admin('PATCH', id, { name: 'Edited GmbH' }), 'pending_verification'],
    ] as const)('and the answer is not stored: the operator %s', async (_name, act, status) => {
      const id = await waiting();
      let release!: (value: VatValidationResult) => void;
      const vies = fake(() => new Promise((resolve) => (release = resolve)));
      const running = run(service({ vies }));
      await vi.waitFor(() => expect(vies.validate).toHaveBeenCalled());

      const res = await act(id, (await read(id)).version);
      expect(res.statusCode, res.body).toBeLessThan(300);
      const decided = await read(id);
      expect(decided).toMatchObject({ status, taxIdRetryAt: undefined, taxIdRetrySince: undefined });

      release(answer('validated'));
      expect(await running).toMatchObject({ dropped: 1 });
      expect(await read(id)).toMatchObject({ status, vatValidationOutcome: 'deferred', version: decided.version });
      expect(await rows(id)).toEqual([]);
      expect(resolved).toEqual([]);
    });

    it('starts the schedule again with a manual check that is not answered, and ends it with one that is', async () => {
      const id = await waiting({ taxId: 'DE111199999', taxIdRetryAt: null, taxIdRetryAttempts: 4 });
      // The harness's registry does not answer for a number that ends in 99999, and knows one that ends in 00000.
      expect((await admin('POST', `${id}/vat-validations`, {})).json()).toMatchObject({ outcome: 'deferred' });
      const again = await read(id);
      expect(again.taxIdRetryAttempts).toBe(0);
      expect(minutesFromNow(again.taxIdRetryAt)).toBe(TAX_ID_RETRY_DELAYS_MS[0] / MINUTE);

      const detail = await h.app.inject({
        method: 'GET', url: `/api/v1/admin/organizations/${id}`, cookies: { b2b_session: 'stub-admin-session' },
      });
      expect(detail.json().data.vatValidation.retry).toEqual({
        nextAttemptAt: again.taxIdRetryAt!.toISOString(),
        attempts: 0,
        maxAttempts: TAX_ID_RETRY_MAX_ATTEMPTS,
        since: again.taxIdRetrySince!.toISOString(),
      });

      await h.em().getConnection().execute(`update "organizations" set "tax_id" = 'DE111100000' where "id" = ?`, [id]);
      expect((await admin('POST', `${id}/vat-validations`, {})).json()).toMatchObject({ outcome: 'validated' });
      expect(await read(id)).toMatchObject({ taxIdRetryAt: undefined, taxIdRetrySince: undefined });
    });
  });
});
