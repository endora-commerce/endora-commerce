import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogEntry, SalesChannel } from '@endora-commerce/platform/kernel';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';

/**
 * `PATCH /api/v1/admin/organizations/:id` runs as one Command,
 * `organization.admin_patch`, whose custom-field step is the one
 * `organizationCommandPort.setCustomFieldValues` runs (`applyCustomFieldMerge`). What an
 * operator sees is unchanged — the 422 shape, the 409 on a stale
 * `expectedUpdatedAt`, the fields it accepts, one audit entry per PATCH — and
 * what changed is underneath: the write and its entry share one transaction on
 * the Command Bus instead of an audit recorded after the flush.
 *
 * The entry names what changed and quotes no value
 * (`specs/conventions/audit-state.md`, D-288, issue #470 ruling O-2): neither
 * the name, the tax id nor a custom-field value reaches the global audit log.
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const DEFINITIONS_URL = '/api/v1/admin/custom-fields/definitions';

describe('PATCH /api/v1/admin/organizations/:id — custom-field values through the Command Bus', () => {
  let h: BackendServerHandle;
  let channelId: string;
  const definitions: string[] = [];
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const taxId = (): string => `PL${uniqueNip()}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const channel = em.create(SalesChannel, {
      code: `cfpatch-${stamp}`,
      name: { en: 'cfpatch' },
      defaultLanguage: 'en',
      languages: ['en'],
      defaultCurrency: 'PLN',
      currencies: ['PLN'],
    });
    await em.persist(channel).flush();
    channelId = channel.id;
    await define({ key: `cfp_note_${stamp}`, labelDefault: 'Sales note' });
    await define({ key: `cfp_tier_${stamp}`, labelDefault: 'Tier' });
  });

  afterAll(async () => {
    for (const id of definitions) {
      await h.app.inject({ method: 'DELETE', url: `${DEFINITIONS_URL}/${id}`, ...ADMIN });
    }
    await teardownBackendServer(h);
  });

  async function define(payload: Record<string, unknown>): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: DEFINITIONS_URL,
      ...ADMIN,
      payload: {
        entityType: 'organization',
        label: {},
        valueType: 'text',
        required: false,
        audience: 'internal',
        sortOrder: 0,
        config: {},
        carryTo: [],
        options: [],
        ...payload,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json().data as { id: string }).id;
    definitions.push(id);
    return id;
  }

  async function undefine(id: string): Promise<void> {
    await h.app.inject({ method: 'DELETE', url: `${DEFINITIONS_URL}/${id}`, ...ADMIN });
    definitions.splice(definitions.indexOf(id), 1);
  }

  async function createOrganization(values: Record<string, unknown>): Promise<{ id: string; taxId: string; updatedAt: string }> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/organizations',
      ...ADMIN,
      payload: {
        name: `CF patch ${stamp}`,
        taxId: taxId(),
        registeredAddress: { street: 'ul. Nowa 1', city: 'Kraków', postalCode: '30-001', country: 'PL' },
        salesChannelIds: [channelId],
        customFieldValues: values,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data as { id: string; taxId: string; updatedAt: string };
  }

  const patch = (id: string, payload: Record<string, unknown>) =>
    h.app.inject({ method: 'PATCH', url: `/api/v1/admin/organizations/${id}`, ...ADMIN, payload });

  const entriesFor = async (id: string) => {
    h.em().clear();
    return h.em().find(AuditLogEntry, { action: 'organization.admin_patch', objectId: id });
  };

  const commandBus = (): CommandBus =>
    (h.container as unknown as { resolve<T>(name: string): T }).resolve<CommandBus>('commandBus');

  it('merges the values, answers them, and records one entry through the Command Bus', async () => {
    const note = `cfp_note_${stamp}`;
    const tier = `cfp_tier_${stamp}`;
    const org = await createOrganization({ [tier]: 'S470-CF-KEPT' });

    const run = vi.spyOn(commandBus(), 'run');
    const record = vi.spyOn(h.auditLogService, 'record');
    try {
      const res = await patch(org.id, {
        name: `S470-RENAMED ${stamp}`,
        vatStatus: 'vat_exempt',
        customFieldValues: { [note]: 'S470-CF' },
        expectedUpdatedAt: org.updatedAt,
      });
      expect(res.statusCode, res.body).toBe(200);
      const data = res.json().data as { name: string; customFieldValues: Record<string, unknown> };
      expect(data.name).toBe(`S470-RENAMED ${stamp}`);
      // An absent key is kept: the panel sends only the keys it shows.
      expect(data.customFieldValues).toEqual({ [tier]: 'S470-CF-KEPT', [note]: 'S470-CF' });

      const actions = run.mock.calls.map(([command]) => (command as Command).action);
      expect(actions).toContain('organization.admin_patch');
      expect(
        record.mock.calls.filter(([input]) => input.action === 'organization.admin_patch'),
      ).toEqual([]);
    } finally {
      run.mockRestore();
      record.mockRestore();
    }

    const entries = await entriesFor(org.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.actorAdminUserId).not.toBeNull();
    // Names, never values (D-288, #470 O-2).
    expectNoAuditValues(entries, ['S470-CF', 'S470-RENAMED', `CF patch ${stamp}`, org.taxId, org.id]);
    expect(entries[0]?.stateBefore).toEqual({ status: 'active', vatStatus: 'vat_payer', fulfilmentStrategy: null });
    expect(entries[0]?.stateAfter).toEqual({
      status: 'active',
      vatStatus: 'vat_exempt',
      fulfilmentStrategy: null,
      changedFields: ['name', 'vatStatus'],
      changedCustomFields: [note],
      // Where the values are: a row of the module's own store (#1031), not a value.
      valueChangeId: expect.any(String),
    });
  });

  it('refuses defined_order without a warehouse in its list, and leaves one stored so before (#3920)', async () => {
    const { id } = await createOrganization({});
    const answer = async (payload: Record<string, unknown>) => {
      const res = await patch(id, payload);
      return [res.statusCode, (res.json() as { error?: { code: string } }).error?.code];
    };
    const refused = [422, ERROR_CODES.FULFILMENT_WAREHOUSE_ORDER_REQUIRED];
    expect(await answer({ fulfilmentStrategy: 'defined_order' })).toEqual(refused);
    expect(await answer({ fulfilmentStrategy: 'defined_order', fulfilmentStrategyWarehouseOrder: [] })).toEqual(refused);
    expect(await answer({ fulfilmentStrategy: 'defined_order', fulfilmentStrategyWarehouseOrder: [randomUUID()] })).toEqual([200, undefined]);
    expect(await answer({ fulfilmentStrategyWarehouseOrder: null })).toEqual(refused);
    await h.em().getConnection().execute(`update organizations set fulfilment_strategy_warehouse_order = null where id = ?`, [id]);
    expect(await answer({ orderConfirmationEmails: ['orders@example.com'] })).toEqual([200, undefined]);
  });

  it('answers the same 422 for an invalid bag and writes nothing — not even the other fields', async () => {
    const tier = `cfp_tier_${stamp}`;
    const org = await createOrganization({ [tier]: 'gold' });
    const required = await define({ key: `cfp_req_${stamp}`, labelDefault: 'Account manager', required: true });
    try {
      const res = await patch(org.id, { name: 'Must not apply', customFieldValues: { [tier]: 'silver' } });
      expect(res.statusCode, res.body).toBe(422);
      const body = res.json() as { error: { code: string; details: Array<{ path: string; issue: string }> } };
      expect(body.error.code).toBe(ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID);
      expect(body.error.details.map((d) => d.path)).toContain(`cfp_req_${stamp}`);
      expect(typeof body.error.details[0]?.issue).toBe('string');
    } finally {
      await undefine(required);
    }

    const [row] = await h.em().execute<Array<{ name: string; custom_field_values: unknown }>>(
      `select "name", "custom_field_values" from "organizations" where "id" = ?`,
      [org.id],
    );
    expect(row!.name).toBe(`CF patch ${stamp}`);
    expect(row!.custom_field_values).toEqual({ [tier]: 'gold' });
    expect(await entriesFor(org.id)).toEqual([]);
  });

  it('keeps the 409 on a stale expectedUpdatedAt, with no write and no entry', async () => {
    const org = await createOrganization({});
    const stale = new Date(new Date(org.updatedAt).getTime() - 60_000).toISOString();
    const res = await patch(org.id, { customFieldValues: { [`cfp_note_${stamp}`]: 'late' }, expectedUpdatedAt: stale });
    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.VERSION_CONFLICT);

    const [row] = await h.em().execute<Array<{ custom_field_values: unknown }>>(
      `select "custom_field_values" from "organizations" where "id" = ?`,
      [org.id],
    );
    expect(row!.custom_field_values).toEqual({});
    expect(await entriesFor(org.id)).toEqual([]);
  });

  it('answers 404 for an unknown organization', async () => {
    const res = await patch(randomUUID(), { name: 'Nobody' });
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.NOT_FOUND);
  });
});
