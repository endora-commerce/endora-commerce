import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminI18nTranslatePort } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { AdminActionsService } from './admin-actions-service.js';

/**
 * Issue #3451 — an action's `required_permissions` is a list of codes, any one of
 * which offers it. Only SQL `null` is ungated: a stored value this service cannot
 * read as a non-empty list of codes hides the action from everyone, holders of
 * `'*'` included, rather than reading as no gate.
 */

function row(actionId: string, requiredPermissions: unknown): Record<string, unknown> {
  return {
    module_id: 'quote_requests',
    action_id: actionId,
    label_key: `actions.${actionId}.label`,
    description_key: null,
    icon: 'Package',
    target_route: `/${actionId}`,
    required_permissions: requiredPermissions,
    keywords: [],
    keywords_key: null,
    weight: 100,
    version: 1,
    when_setting: null,
  };
}

const i18n: AdminI18nTranslatePort = {
  translate: async (_m, key) => key,
  translatePlural: async () => {
    throw new Error('translatePlural is not used here');
  },
  translateRich: async () => {
    throw new Error('translateRich is not used here');
  },
};

async function visibleTo(rows: Record<string, unknown>[], held: string[]): Promise<string[]> {
  const svc = new AdminActionsService({
    em: () => ({ execute: async () => rows }) as unknown as EntityManager,
    i18nService: i18n,
    permissionService: { listPermissions: async () => held },
  });
  const result = await svc.listVisibleForOperator({ language: 'en', adminUserId: 'u1' });
  return result.actions.map((a) => a.actionId).sort();
}

describe('admin_actions — an action offered to any one of several codes', () => {
  const rows = [row('open-rfq-inbox', ['rfqs:read', 'rfqs:handle']), row('open-anything', null)];

  it('is visible to an operator holding either code', async () => {
    expect(await visibleTo(rows, ['rfqs:read'])).toEqual(['open-anything', 'open-rfq-inbox']);
    expect(await visibleTo(rows, ['rfqs:handle'])).toEqual(['open-anything', 'open-rfq-inbox']);
    expect(await visibleTo(rows, ['rfqs:read', 'rfqs:handle'])).toEqual(['open-anything', 'open-rfq-inbox']);
  });

  it('is hidden from an operator holding neither code', async () => {
    expect(await visibleTo(rows, ['catalog:read'])).toEqual(['open-anything']);
    expect(await visibleTo(rows, [])).toEqual(['open-anything']);
  });

  it('is visible to an operator holding every code', async () => {
    expect(await visibleTo(rows, ['*'])).toEqual(['open-anything', 'open-rfq-inbox']);
  });

  it('reads a single-code list as that code', async () => {
    const single = [row('open-orders', ['orders:read'])];
    expect(await visibleTo(single, ['orders:read'])).toEqual(['open-orders']);
    expect(await visibleTo(single, ['orders:write'])).toEqual([]);
  });

  it('reads a list stored as JSON text the same way', async () => {
    const text = [row('open-rfq-inbox', JSON.stringify(['rfqs:read', 'rfqs:handle']))];
    expect(await visibleTo(text, ['rfqs:handle'])).toEqual(['open-rfq-inbox']);
    expect(await visibleTo(text, ['catalog:read'])).toEqual([]);
  });
});

describe('admin_actions — a stored gate it cannot read is closed, never ungated', () => {
  it('hides an action whose list is empty', async () => {
    const rows = [row('empty', [])];
    expect(await visibleTo(rows, ['rfqs:read'])).toEqual([]);
    expect(await visibleTo(rows, ['*'])).toEqual([]);
  });

  it.each([
    ['a bare string', 'rfqs:read'],
    ['a number', 42],
    ['an object', { code: 'rfqs:read' }],
    ['a list holding a non-string', ['rfqs:read', 7]],
    ['a list holding an empty code', ['rfqs:read', '']],
    ['text that is not JSON', '{not json'],
  ])('hides an action whose stored gate is %s', async (_label, value) => {
    const rows = [row('unreadable', value)];
    expect(await visibleTo(rows, ['rfqs:read'])).toEqual([]);
    expect(await visibleTo(rows, ['*'])).toEqual([]);
  });
});
