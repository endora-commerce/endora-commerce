import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminI18nTranslatePort, PermissionReadPort } from '@endora-commerce/contracts';
import { describe, expect, it, vi } from 'vitest';
import { AdminActionsService } from './admin-actions-service.js';

/**
 * Issue #3964 — a manifest action's `audience: 'all-customers'` reaches the palette: the action is
 * offered only to an administrator who sees every customer. The reach is read on every request, not
 * from the snapshot cached per permission set, so an administrator whose reach is restricted later
 * stops seeing it on the next read. A reach that cannot be read, and a stored audience this host
 * does not know, hide the action; an action without an audience is served exactly as before.
 */

function row(actionId: string, audience: unknown = null): Record<string, unknown> {
  return {
    module_id: 'orders',
    action_id: actionId,
    label_key: `actions.${actionId}.label`,
    description_key: null,
    icon: 'Boxes',
    target_route: `/orders/${actionId}`,
    required_permissions: null,
    keywords: [],
    keywords_key: null,
    weight: 100,
    version: 1,
    when_setting: null,
    audience,
  };
}

const rows = [row('open-orders'), row('stock-settlement', 'all-customers'), row('from-a-newer-host', 'some-customers')];

const i18n: AdminI18nTranslatePort = {
  translate: async (_m, key) => key,
  translatePlural: async () => {
    throw new Error('translatePlural is not used here');
  },
  translateRich: async () => {
    throw new Error('translateRich is not used here');
  },
};
const permissions: Pick<PermissionReadPort, 'listPermissions'> = {
  listPermissions: async () => ['*'],
};

function service(seesEveryCustomer: (() => boolean) | undefined, log = { info: vi.fn(), warn: vi.fn() }) {
  return new AdminActionsService({
    em: () => ({ execute: async () => rows }) as unknown as EntityManager,
    i18nService: i18n,
    permissionService: permissions,
    log,
    ...(seesEveryCustomer === undefined ? {} : { seesEveryCustomer }),
  });
}

async function ids(svc: AdminActionsService): Promise<string[]> {
  const result = await svc.listVisibleForOperator({ language: 'en', adminUserId: 'u1' });
  return result.actions.map((a) => a.actionId).sort();
}

describe('admin_actions — audience on palette actions (issue #3964)', () => {
  it('offers an all-customers action to an administrator who sees every customer', async () => {
    expect(await ids(service(() => true))).toEqual(['open-orders', 'stock-settlement']);
  });

  it('leaves it out for an administrator whose customer reach is restricted, and keeps the others', async () => {
    expect(await ids(service(() => false))).toEqual(['open-orders']);
  });

  it('judges the reach on every read, so a reach restricted later hides the action from the cached snapshot', async () => {
    let everyCustomer = true;
    const svc = service(() => everyCustomer);
    expect(await ids(svc)).toEqual(['open-orders', 'stock-settlement']);
    everyCustomer = false;
    expect(await ids(svc)).toEqual(['open-orders']);
    expect(svc.stats.cacheHits).toBe(1);
    everyCustomer = true;
    expect(await ids(svc)).toEqual(['open-orders', 'stock-settlement']);
  });

  it('leaves it out when the reach cannot be read, logs why, and still serves the actions without an audience', async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    const failing = service(() => {
      throw new Error('no tenant context');
    }, log);
    expect(await ids(failing)).toEqual(['open-orders']);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('no tenant context'));
    // A composition that wires no reach at all reads it as unreadable, never as every customer.
    expect(await ids(service(undefined))).toEqual(['open-orders']);
  });

  it('does not read the reach when no action carries an audience', async () => {
    const seesEveryCustomer = vi.fn(() => true);
    const svc = new AdminActionsService({
      em: () => ({ execute: async () => [row('open-orders')] }) as unknown as EntityManager,
      i18nService: i18n,
      permissionService: permissions,
      seesEveryCustomer,
    });
    expect(await ids(svc)).toEqual(['open-orders']);
    expect(seesEveryCustomer).not.toHaveBeenCalled();
  });

  it('hides an action whose stored audience this host does not know, from every administrator', async () => {
    const svc = service(() => true);
    expect(await ids(svc)).not.toContain('from-a-newer-host');
  });
});
