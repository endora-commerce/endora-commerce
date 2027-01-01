import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { describe, expect, it, vi } from 'vitest';
import { ApiKeyService, type ApiKeyBindingPorts } from './api-key-service.js';

/**
 * `specs/202-product-visibility-rules/` (T122; FR-098, FR-100, P2; TM-17) — an administrator whose role is mapped to
 * a product visibility category, or fail-closed, cannot create an API key: a key acts with the
 * system scope, so it would carry them past the order and quote line checks.
 *
 * The refusal is the first thing `create` does — after the route's permission and body schema,
 * before the scope ceiling and before the binding is looked up — so the answer is the same whatever
 * scopes and binding the request names. It names no category. Nothing is written or audited; one
 * `warn` line is logged.
 */

const ADMIN_ID = '00000000-0000-4000-8000-000000193a01';
const ORG_ID = '00000000-0000-4000-8000-000000193a02';

function build(restricted: boolean | Error) {
  const persisted: unknown[] = [];
  const em = {
    create: (_entity: unknown, data: Record<string, unknown>) => ({ id: 'key-1', ...data }),
    persist: (row: unknown) => {
      persisted.push(row);
    },
    flush: async () => undefined,
  } as unknown as EntityManager;
  const emFactory = vi.fn(() => em);
  const lookedUp: string[] = [];
  const bindingPorts = new Proxy({} as ApiKeyBindingPorts, {
    get(_target, port: string) {
      lookedUp.push(port);
      throw new Error(`the binding port ${port} was asked`);
    },
  });
  const isRestricted = vi.fn(async (adminUserId: string) => {
    expect(adminUserId).toBe(ADMIN_ID);
    if (restricted instanceof Error) throw restricted;
    return restricted;
  });
  const record = vi.fn();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  // Issue #2474 — the write is a Command; this stand-in bus runs it on the same store and counts
  // the entry it would record, so a refusal is seen to run no Command and record nothing.
  const commandBus = {
    run: async <T>(command: Command<T>): Promise<T> => {
      const out = await command.run({ em } as unknown as CommandContext);
      record(out);
      return out.result;
    },
  };
  const service = new ApiKeyService(emFactory, bindingPorts, commandBus, { isRestricted }, log);
  return { service, persisted, emFactory, lookedUp, isRestricted, record, log };
}

const REFUSAL = {
  statusCode: 403,
  code: 'FORBIDDEN',
  details: { reason: 'product_visibility_restricted', code: 'product_visibility_restricted_api_key_create' },
};

describe('ApiKeyService.create — a restricted administrator is refused (spec 202, FR-098)', () => {
  it('refuses with FORBIDDEN and exactly the reason and the sentence token, writing nothing', async () => {
    const { service, persisted, emFactory, record, log } = build(true);

    const refusal = await service
      .create({ name: 'erp', scopes: ['orders:write'], createdByAdminUserId: ADMIN_ID, grantorPermissions: async () => ['orders:write'] })
      .then(
        () => {
          throw new Error('expected a refusal');
        },
        (error: unknown) => error as { statusCode: number; code: string; details: unknown; message: string },
      );

    expect(refusal).toMatchObject(REFUSAL);
    expect(refusal.details).toEqual(REFUSAL.details);
    expect(persisted).toEqual([]);
    expect(emFactory).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![0]).toMatchObject({ adminUserId: ADMIN_ID, action: 'api_key.create', reason: 'product_visibility_restricted' });
  });

  it('refuses before the scope ceiling: no API_KEY_SCOPE_NOT_HELD even for scopes the issuer lacks', async () => {
    const { service } = build(true);
    await expect(
      service.create({ name: 'erp', scopes: ['catalog:write'], createdByAdminUserId: ADMIN_ID, grantorPermissions: async () => ['integrations:manage'] }),
    ).rejects.toMatchObject(REFUSAL);
  });

  it('refuses before the binding is looked up (P2)', async () => {
    const { service, lookedUp } = build(true);
    await expect(
      service.create({
        name: 'distributor',
        scopes: ['orders:write'],
        binding: { organizationId: ORG_ID, salesChannelId: ORG_ID, customerAccountId: ORG_ID },
        createdByAdminUserId: ADMIN_ID,
        grantorPermissions: async () => ['orders:write'],
      }),
    ).rejects.toMatchObject(REFUSAL);
    expect(lookedUp).toEqual([]);
  });

  it("refuses before the issuer's permissions are read: the refusal is the first read after the route permission", async () => {
    const { service } = build(true);
    const grantorPermissions = vi.fn(async () => ['orders:write']);
    await expect(
      service.create({ name: 'erp', scopes: ['orders:write'], createdByAdminUserId: ADMIN_ID, grantorPermissions }),
    ).rejects.toMatchObject(REFUSAL);
    expect(grantorPermissions).not.toHaveBeenCalled();
  });

  it("reads an unrestricted issuer's permissions once, after the restriction", async () => {
    const order: string[] = [];
    const { service, isRestricted } = build(false);
    isRestricted.mockImplementationOnce(async () => {
      order.push('restriction');
      return false;
    });
    const grantorPermissions = vi.fn(async () => {
      order.push('permissions');
      return ['catalog:read'];
    });
    await service.create({ name: 'pim', scopes: ['catalog:read'], createdByAdminUserId: ADMIN_ID, grantorPermissions });
    expect(order).toEqual(['restriction', 'permissions']);
    expect(grantorPermissions).toHaveBeenCalledTimes(1);
  });

  it('does not catch a failing restriction read: no key is minted (TM-3 (4))', async () => {
    const failure = new Error('scope unreadable');
    const { service, persisted } = build(failure);
    await expect(
      service.create({ name: 'erp', scopes: ['orders:write'], createdByAdminUserId: ADMIN_ID, grantorPermissions: async () => ['orders:write'] }),
    ).rejects.toBe(failure);
    expect(persisted).toEqual([]);
  });

  it('an unrestricted administrator creates a key as today, the restriction read once', async () => {
    const { service, persisted, isRestricted, log } = build(false);
    const { apiKey, bearerToken } = await service.create({
      name: 'pim',
      scopes: ['catalog:read'],
      createdByAdminUserId: ADMIN_ID,
      grantorPermissions: async () => ['catalog:read'],
    });
    expect(apiKey.scopes).toEqual(['catalog:read']);
    expect(bearerToken).toMatch(/^sk_live_/);
    expect(persisted).toHaveLength(1);
    expect(isRestricted).toHaveBeenCalledTimes(1);
    expect(log.warn).not.toHaveBeenCalled();
  });
});
