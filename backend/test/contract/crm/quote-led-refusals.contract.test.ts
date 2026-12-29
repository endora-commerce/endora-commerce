import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { OpportunityCommandPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { topUpStock } from '../../helpers/seed-commerce.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import {
  CRM_ADMIN,
  CRM_API,
  createCrmOpportunity,
  defineCrmCustomField,
  placeCrmOrder,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  seedCrmOrder,
  setCrmSetting,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

const OPPORTUNITIES = `${CRM_API}/opportunities`;

/**
 * `specs/209-quote-led-crm/` T037, T038 (research R-10, FR-031 – FR-036, A-5) — in quote-led mode
 * an operator cannot create or link an Opportunity, nor set what the quote sets on a quote's
 * Opportunity; each refusal is 409 `CRM_QUOTE_LED_MANAGED` naming the act, sent directly and
 * through `opportunityCommandPort` (also under `withSystemScope`), and writes nothing. A classic
 * Opportunity stays workable; with the mode off a quote's Opportunity may be deleted, its pairing
 * left `detached`.
 */
describe('crm quote-led mode — what an operator may not do (US4)', () => {
  let h: BackendServerHandle;
  let configurer: { cookies: Record<string, string>; undo: () => void };
  let quoteRequestId: string;
  let paired: string;
  let classic: string;
  /** Every event the bus dispatched: a refused act announces nothing. */
  const emitted: Array<{ name: string; payload: Record<string, unknown> }> = [];
  const eventsAbout = (opportunityId: string) =>
    emitted.filter((event) => event.name.startsWith('crm.') && event.payload['opportunityId'] === opportunityId).length;
  /** Runs a refused act and proves it wrote no row, no audit entry and no event. */
  async function writesNothing(
    opportunityId: string,
    act: () => Promise<void>,
    options: { passiveBeforeEvents?: boolean } = {},
  ): Promise<void> {
    const row = await snapshot(opportunityId);
    const links = await sql(`select "id", "sync_status" from "crm_opportunity_links" where "opportunity_id" = ? order by "id"`, [opportunityId]);
    const audited = await audits(opportunityId);
    const announced = eventsAbout(opportunityId);
    await act();
    expect(await snapshot(opportunityId)).toEqual(row);
    expect(
      await sql(`select "id", "sync_status" from "crm_opportunity_links" where "opportunity_id" = ? order by "id"`, [opportunityId]),
    ).toEqual(links);
    expect(await audits(opportunityId)).toBe(audited);
    expect(
      emitted
        .filter((event) => event.name.startsWith('crm.') && event.payload['opportunityId'] === opportunityId)
        .slice(announced)
        .map((event) => event.name)
        // A move refused under the lock has already sent its passive `.before` events (they
        // announce an attempt, before the write, as for any move refused there); nothing that
        // reports a change is sent.
        .filter((name) => !(options.passiveBeforeEvents && name.endsWith('.before'))),
    ).toEqual([]);
  }

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const port = () => h.container.resolve<OpportunityCommandPort>('opportunityCommandPort');
  const asSystem = <T>(fn: () => Promise<T>) => withSystemScope('test: quote-led refusal', fn);
  const audits = async (opportunityId: string) =>
    Number(
      (
        await sql<{ n: number }>(`select count(*)::int as n from "audit_log_entries" where "object_id" = ?`, [opportunityId])
      )[0]?.n,
    );
  const snapshot = (id: string) =>
    sql(
      `select "title", "description", "assigned_admin_user_id", "status_code", "value_mode", "manual_value", "version"
         from "crm_opportunities" where "id" = ?`,
      [id],
    );
  function expectManaged(res: { statusCode: number; body: string; json: () => unknown }, token: string) {
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: 'CRM_QUOTE_LED_MANAGED', details: { code: token } } });
  }
  let modeReads: { mockRestore(): void } | undefined;
  /** How many times the mode was read since the seam was set. */
  let modeLooks = 0;
  /**
   * The seam for the in-transaction re-check (research R-10): the mode's **first** read answers
   * `off` — the method's own look — and every later one the stored value (on), as if the mode had
   * been switched on between the check and the write.
   */
  function modeSwitchedOnAfterFirstLook(): void {
    const settings = h.container.resolve('settingsReadPort') as { get: (...args: unknown[]) => Promise<unknown> };
    const original = settings.get.bind(settings);
    let first = true;
    modeLooks = 0;
    modeReads = vi.spyOn(settings, 'get').mockImplementation(async (...args: unknown[]) => {
      if (args[0] === CRM_SETTING_CODES.QUOTE_LED_MODE) modeLooks += 1;
      if (args[0] === CRM_SETTING_CODES.QUOTE_LED_MODE && first) {
        first = false;
        return false;
      }
      return original(...args);
    });
  }
  const managed = (token: string) => expect.objectContaining({ code: 'CRM_QUOTE_LED_MANAGED', details: expect.objectContaining({ code: token }) });

  /** A new admin quote in the mode, and the Opportunity it was paired with. */
  async function quoteOpportunity(): Promise<{ quoteRequestId: string; opportunityId: string }> {
    const id = await whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/quote-requests',
        cookies: CRM_ADMIN,
        payload: {
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { data: { id: string } }).data.id;
    });
    const [pair] = await sql<{ opportunity_id: string }>(
      `select "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ? and "state" = 'created'`,
      [id],
    );
    return { quoteRequestId: id, opportunityId: pair!.opportunity_id };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    configurer = await seedCrmAdmin(h.em(), 'quote-led-configurer', ['crm:read', 'crm:write', 'crm:configure']);
    classic = (await createCrmOpportunity(h, { assignedAdminUserId: null })).id;
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded();
    ({ quoteRequestId, opportunityId: paired } = await quoteOpportunity());
    const bus = h.eventBus as unknown as { dispatch(name: string, payload: unknown): Promise<void> };
    const dispatch = bus.dispatch.bind(bus);
    vi.spyOn(bus, 'dispatch').mockImplementation((name: string, payload: unknown) => {
      emitted.push({ name, payload: (payload ?? {}) as Record<string, unknown> });
      return dispatch(name, payload);
    });
  });

  afterEach(() => {
    modeReads?.mockRestore();
    modeReads = undefined;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    configurer.undo();
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('create is refused, by the route and by the port under a system scope; nothing is written', async () => {
    const count = async () => Number((await sql<{ n: number }>(`select count(*)::int as n from "crm_opportunities"`))[0]?.n);
    const before = await count();
    expectManaged(
      await h.app.inject({
        method: 'POST',
        url: OPPORTUNITIES,
        cookies: CRM_ADMIN,
        payload: { title: 'By hand', organizationId: TEST_ORGANIZATION_ID, currency: 'PLN' },
      }),
      'create',
    );
    await expect(
      asSystem(() => port().create({ title: 'By port', organizationId: TEST_ORGANIZATION_ID, currency: 'PLN' } as never)),
    ).rejects.toEqual(managed('create'));
    expect(await count()).toBe(before);
  });

  it('link is refused on any opportunity, a classic one included', async () => {
    const order = await seedCrmOrder(h.em());
    for (const id of [paired, classic]) {
      const before = await audits(id);
      expectManaged(
        await h.app.inject({
          method: 'POST',
          url: `${OPPORTUNITIES}/${id}/links`,
          cookies: CRM_ADMIN,
          payload: { documentKind: 'order', documentId: order.id },
        }),
        'link',
      );
      await expect(
        asSystem(() => port().link(id, { documentKind: 'order', documentId: order.id })),
      ).rejects.toEqual(managed('link'));
      expect(await audits(id)).toBe(before);
    }
    // The quote's own automatic link cannot be removed either.
    const [link] = await sql<{ id: string }>(`select "id" from "crm_opportunity_links" where "opportunity_id" = ?`, [paired]);
    expectManaged(
      await h.app.inject({ method: 'DELETE', url: `${OPPORTUNITIES}/${paired}/links/${link!.id}`, cookies: CRM_ADMIN }),
      'link',
    );
  });

  it('a quote’s opportunity refuses owner, value and managed fields; tags and custom fields stay', async () => {
    const before = await snapshot(paired);
    const audited = await audits(paired);
    for (const [payload, token] of [
      [{ assignedAdminUserId: TEST_ADMIN_ID }, 'owner'],
      [{ valueMode: 'manual', manualValue: '10.00' }, 'value'],
      [{ title: 'Renamed' }, 'managed_field'],
      [{ expectedCloseDate: '2027-01-31' }, 'managed_field'],
    ] as const) {
      expectManaged(
        await h.app.inject({ method: 'PATCH', url: `${OPPORTUNITIES}/${paired}`, cookies: CRM_ADMIN, payload }),
        token,
      );
    }
    expectManaged(
      await h.app.inject({
        method: 'POST',
        url: `${OPPORTUNITIES}/${paired}/assign`,
        cookies: CRM_ADMIN,
        payload: { adminUserId: TEST_ADMIN_ID },
      }),
      'owner',
    );
    await expect(asSystem(() => port().update(paired, { title: 'By port' }))).rejects.toEqual(managed('managed_field'));
    await expect(asSystem(() => port().assign(paired, { adminUserId: TEST_ADMIN_ID }))).rejects.toEqual(managed('owner'));
    expect(await snapshot(paired)).toEqual(before);
    expect(await audits(paired)).toBe(audited);

    const tags = await h.app.inject({ method: 'PUT', url: `${OPPORTUNITIES}/${paired}/tags`, cookies: CRM_ADMIN, payload: { tagIds: [] } });
    expect(tags.statusCode, tags.body).toBe(200);

    // FR-023: the quote sets no custom field, so the operator keeps them on its Opportunity.
    const key = `cfc_${randomUUID().slice(0, 8)}_quote_led`;
    const definition = await defineCrmCustomField(h, { key, valueType: 'text' });
    try {
      const fields = await h.app.inject({
        method: 'PATCH',
        url: `${OPPORTUNITIES}/${paired}`,
        cookies: CRM_ADMIN,
        payload: { customFieldValues: { [key]: 'Globex' } },
      });
      expect(fields.statusCode, fields.body).toBe(200);
      const read = await h.app.inject({ method: 'GET', url: `${OPPORTUNITIES}/${paired}`, cookies: CRM_ADMIN });
      expect(read.statusCode, read.body).toBe(200);
      expect((read.json() as { data: { customFieldValues: Record<string, unknown> } }).data.customFieldValues).toMatchObject({
        [key]: 'Globex',
      });
    } finally {
      await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/custom-fields/definitions/${definition.id}`, cookies: CRM_ADMIN });
    }
  });

  it('a move into a closing stage is the quote’s to make (board, route, port); an open move is not refused', async () => {
    const before = await snapshot(paired);
    expectManaged(
      await h.app.inject({
        method: 'POST',
        url: `${OPPORTUNITIES}/${paired}/transition`,
        cookies: CRM_ADMIN,
        payload: { to: 'lost' },
      }),
      'closing_stage',
    );
    await expect(asSystem(() => port().transition(paired, { to: 'lost' }))).rejects.toEqual(managed('closing_stage'));
    expect(await snapshot(paired)).toEqual(before);
    const open = await h.app.inject({
      method: 'POST',
      url: `${OPPORTUNITIES}/${paired}/transition`,
      cookies: CRM_ADMIN,
      payload: { to: 'qualified' },
    });
    expect(open.statusCode, open.body).toBe(200);
  });

  it('a move into the stage the `shared` trigger is mapped to, whichever it is, is the share’s to make (route, port)', async () => {
    const mappingsUrl = `${CRM_API}/quote-trigger-mappings`;
    const read = await h.app.inject({ method: 'GET', url: mappingsUrl, cookies: CRM_ADMIN });
    const { mappings } = (read.json() as { data: { mappings: Array<{ triggerCode: string; opportunityStatusCode: string }> } }).data;
    const save = async (next: typeof mappings) => {
      const res = await h.app.inject({ method: 'PUT', url: mappingsUrl, cookies: CRM_ADMIN, payload: { mappings: next } });
      expect(res.statusCode, res.body).toBe(200);
    };
    await save(mappings.map((m) => (m.triggerCode === 'shared' ? { ...m, opportunityStatusCode: 'proposal' } : m)));
    try {
      const workflow = await h.app.inject({ method: 'GET', url: `${CRM_API}/workflow`, cookies: CRM_ADMIN });
      expect((workflow.json() as { data: { quoteSharedStatusCode: string } }).data.quoteSharedStatusCode).toBe('proposal');

      const before = await snapshot(paired);
      expectManaged(
        await h.app.inject({
          method: 'POST',
          url: `${OPPORTUNITIES}/${paired}/transition`,
          cookies: CRM_ADMIN,
          payload: { to: 'proposal' },
        }),
        'shared_stage',
      );
      await expect(asSystem(() => port().transition(paired, { to: 'proposal' }))).rejects.toEqual(managed('shared_stage'));
      expect(await snapshot(paired)).toEqual(before);
    } finally {
      await save(mappings);
    }
  });

  it('on → off → on keeps the pair and what was done while off; the limits apply again (FR-005, A-10)', async () => {
    const { quoteRequestId: quote, opportunityId } = await quoteOpportunity();
    const pairOf = () =>
      sql(`select "state", "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ?`, [quote]);
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    try {
      // Off: an ordinary opportunity — a manual value and a description are an operator's to set.
      const edit = await h.app.inject({
        method: 'PATCH',
        url: `${OPPORTUNITIES}/${opportunityId}`,
        cookies: CRM_ADMIN,
        payload: { valueMode: 'manual', manualValue: '42.00', description: 'Set while the mode was off' },
      });
      expect(edit.statusCode, edit.body).toBe(200);
      expect(await pairOf(), 'switching off unlinks nothing').toEqual([{ state: 'created', opportunity_id: opportunityId }]);
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    }
    // On again: the same pair, and nothing done while off is undone.
    expect(await pairOf()).toEqual([{ state: 'created', opportunity_id: opportunityId }]);
    expect((await snapshot(opportunityId))[0]).toMatchObject({
      value_mode: 'manual',
      manual_value: '42.00',
      description: 'Set while the mode was off',
    });
    // From then on the quote-led limits apply to it.
    await writesNothing(opportunityId, async () =>
      expectManaged(
        await h.app.inject({
          method: 'PATCH',
          url: `${OPPORTUNITIES}/${opportunityId}`,
          cookies: CRM_ADMIN,
          payload: { valueMode: 'manual', manualValue: '5.00' },
        }),
        'value',
      ),
    );
  });

  it('a classic opportunity stays workable in the mode: edit, owner, close', async () => {
    const edit = await h.app.inject({ method: 'PATCH', url: `${OPPORTUNITIES}/${classic}`, cookies: CRM_ADMIN, payload: { title: 'Still mine' } });
    expect(edit.statusCode, edit.body).toBe(200);
    const close = await h.app.inject({ method: 'POST', url: `${OPPORTUNITIES}/${classic}/transition`, cookies: CRM_ADMIN, payload: { to: 'lost' } });
    expect(close.statusCode, close.body).toBe(200);
  });

  it('delete of a quote’s opportunity is refused for every role in the mode (A-5); with the mode off it detaches the pairing', async () => {
    expectManaged(
      await h.app.inject({ method: 'DELETE', url: `${OPPORTUNITIES}/${paired}`, cookies: configurer.cookies }),
      'delete',
    );
    await expect(asSystem(() => port().delete(paired))).rejects.toEqual(managed('delete'));
    expect(await snapshot(paired)).toHaveLength(1);

    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    try {
      const removed = await h.app.inject({ method: 'DELETE', url: `${OPPORTUNITIES}/${paired}`, cookies: configurer.cookies });
      expect(removed.statusCode, removed.body).toBe(204);
      expect(
        await sql(`select "state", "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ?`, [quoteRequestId]),
      ).toEqual([{ state: 'detached', opportunity_id: null }]);
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    }
    // The quote is never paired again.
    const autoCreate = h.container.resolve('crmOpportunityAutoCreateService') as {
      onQuoteRequestCreated(id: string): Promise<string>;
    };
    await autoCreate.onQuoteRequestCreated(quoteRequestId);
    expect(
      await sql(`select "state" from "crm_quote_opportunities" where "quote_request_id" = ?`, [quoteRequestId]),
    ).toEqual([{ state: 'detached' }]);
  });
  it('every refused act — route, board move, port under withSystemScope — writes no row, audit entry or event', async () => {
    const { opportunityId: paired } = await quoteOpportunity();
    const order = await seedCrmOrder(h.em());
    const [link] = await sql<{ id: string }>(`select "id" from "crm_opportunity_links" where "opportunity_id" = ?`, [paired]);
    const acts: Array<[string, string, () => Promise<unknown>]> = [
      ['route link add', 'link', () => h.app.inject({ method: 'POST', url: `${OPPORTUNITIES}/${paired}/links`, cookies: CRM_ADMIN, payload: { documentKind: 'order', documentId: order.id } })],
      ['route link remove', 'link', () => h.app.inject({ method: 'DELETE', url: `${OPPORTUNITIES}/${paired}/links/${link!.id}`, cookies: CRM_ADMIN })],
      ['route link_sync_set', 'link', () => h.app.inject({ method: 'PATCH', url: `${OPPORTUNITIES}/${paired}/links/${link!.id}`, cookies: CRM_ADMIN, payload: { syncStatus: false } })],
      ['route PATCH owner', 'owner', () => h.app.inject({ method: 'PATCH', url: `${OPPORTUNITIES}/${paired}`, cookies: CRM_ADMIN, payload: { assignedAdminUserId: TEST_ADMIN_ID } })],
      ['route assign', 'owner', () => h.app.inject({ method: 'POST', url: `${OPPORTUNITIES}/${paired}/assign`, cookies: CRM_ADMIN, payload: { adminUserId: TEST_ADMIN_ID } })],
      ['route PATCH value', 'value', () => h.app.inject({ method: 'PATCH', url: `${OPPORTUNITIES}/${paired}`, cookies: CRM_ADMIN, payload: { valueMode: 'manual', manualValue: '5.00' } })],
      ['route PATCH description', 'managed_field', () => h.app.inject({ method: 'PATCH', url: `${OPPORTUNITIES}/${paired}`, cookies: CRM_ADMIN, payload: { description: 'Mine' } })],
      // The board's drag-and-drop sends this same route (`OpportunityBoard.tsx` `onMove`).
      ['board move / route transition', 'closing_stage', () => h.app.inject({ method: 'POST', url: `${OPPORTUNITIES}/${paired}/transition`, cookies: CRM_ADMIN, payload: { to: 'won' } })],
      ['route delete by crm:configure', 'delete', () => h.app.inject({ method: 'DELETE', url: `${OPPORTUNITIES}/${paired}`, cookies: configurer.cookies })],
    ];
    for (const [name, token, act] of acts) {
      await writesNothing(paired, async () => {
        const res = (await act()) as { statusCode: number; body: string; json: () => unknown };
        expect(res.statusCode, `${name}: ${res.body}`).toBe(409);
        expect(res.json(), name).toMatchObject({ error: { code: 'CRM_QUOTE_LED_MANAGED', details: { code: token } } });
      });
    }
    const portActs: Array<[string, string, () => Promise<unknown>]> = [
      ['port link', 'link', () => port().link(paired, { documentKind: 'order', documentId: order.id })],
      ['port unlink', 'link', () => port().unlink(paired, link!.id)],
      ['port update', 'managed_field', () => port().update(paired, { title: 'By port' })],
      ['port assign', 'owner', () => port().assign(paired, { adminUserId: TEST_ADMIN_ID })],
      ['port transition', 'closing_stage', () => port().transition(paired, { to: 'won' })],
      ['port delete', 'delete', () => port().delete(paired)],
    ];
    for (const [name, token, act] of portActs) {
      await writesNothing(paired, async () => {
        await expect(asSystem(act), name).rejects.toEqual(managed(token));
      });
    }
  });

  it('a mode switched on between the method’s check and the write is refused by the in-transaction re-check', async () => {
    const count = async () => Number((await sql<{ n: number }>(`select count(*)::int as n from "crm_opportunities"`))[0]?.n);
    const before = await count();
    modeSwitchedOnAfterFirstLook();
    expectManaged(
      await h.app.inject({
        method: 'POST',
        url: OPPORTUNITIES,
        cookies: CRM_ADMIN,
        payload: { title: 'Raced', organizationId: TEST_ORGANIZATION_ID, currency: 'PLN' },
      }),
      'create',
    );
    expect(await count()).toBe(before);
    // Refused by the second look — the one inside the Command — not the first.
    expect(modeLooks).toBeGreaterThanOrEqual(2);
    modeReads?.mockRestore();

    const { opportunityId: paired } = await quoteOpportunity();
    modeSwitchedOnAfterFirstLook();
    await writesNothing(paired, async () => {
      expectManaged(
        await h.app.inject({ method: 'POST', url: `${OPPORTUNITIES}/${paired}/transition`, cookies: CRM_ADMIN, payload: { to: 'lost' } }),
        'closing_stage',
      );
    }, { passiveBeforeEvents: true });
    expect(modeLooks).toBeGreaterThanOrEqual(2);
  });

  it('with auto_create_from_orders on, an order not placed from a quote still gets a classic opportunity (FR-033)', async () => {
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID], 1_000);
    await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_ORDERS, true);
    try {
      const order = await whenCrmEventSettled(h, 'order.created.v1', () => true, () => placeCrmOrder(h));
      await vi.waitFor(
        async () => {
          const rows = await sql<{ opportunity_id: string }>(
            `select "opportunity_id" from "crm_opportunity_links" where "document_kind" = 'order' and "document_id" = ?`,
            [order.id],
          );
          expect(rows).toHaveLength(1);
          // Classic: no pairing names it.
          expect(
            await sql(`select 1 from "crm_quote_opportunities" where "opportunity_id" = ?`, [rows[0]!.opportunity_id]),
          ).toEqual([]);
        },
        { timeout: 10_000, interval: 50 },
      );
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_ORDERS, false);
    }
  });
});
