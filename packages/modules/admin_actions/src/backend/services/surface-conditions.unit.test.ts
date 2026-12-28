import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminI18nTranslatePort, PermissionReadPort, SurfaceFlags } from '@endora-commerce/contracts';
import { describe, expect, it, vi } from 'vitest';
import { AdminActionsService } from './admin-actions-service.js';

/**
 * `specs/209-quote-led-crm/` T057 — a manifest action's `whenSetting` reaches the palette: the
 * row's condition is judged on every read against the surface flags of that moment. A flag that is
 * missing or could not be read is judged by its declared default, `false` (maintainer review,
 * 2026-12-12): the classic actions (`equals: false`) are served as before the flag existed, and the
 * quote-led ones (`equals: true`) stay hidden — the same predicate the admin applies.
 */

function row(actionId: string, whenSetting: unknown = null): Record<string, unknown> {
  return {
    module_id: 'crm',
    action_id: actionId,
    label_key: `actions.${actionId}.label`,
    description_key: null,
    icon: 'Package',
    target_route: `/crm/${actionId}`,
    required_permissions: null,
    keywords: [],
    keywords_key: null,
    weight: 100,
    version: 1,
    when_setting: whenSetting,
  };
}

const rows = [
  row('open-calendar'),
  row('open-opportunities', { code: 'crm.quote_led_mode', equals: false }),
  row('open-quotes-board', { code: 'crm.quote_led_mode', equals: true }),
];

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

function service(read: (() => Promise<SurfaceFlags>) | undefined, log = { info: vi.fn(), warn: vi.fn() }) {
  return new AdminActionsService({
    em: () => ({ execute: async () => rows }) as unknown as EntityManager,
    i18nService: i18n,
    permissionService: permissions,
    log,
    ...(read === undefined ? {} : { surfaceFlags: { read } }),
  });
}

async function ids(svc: AdminActionsService): Promise<string[]> {
  const result = await svc.listVisibleForOperator({ language: 'en', adminUserId: 'u1' });
  return result.actions.map((a) => a.actionId).sort();
}

describe('admin_actions — whenSetting on palette actions', () => {
  it('serves the actions whose condition holds, and the unconditioned ones', async () => {
    expect(await ids(service(async () => ({ 'crm.quote_led_mode': true })))).toEqual(['open-calendar', 'open-quotes-board']);
    expect(await ids(service(async () => ({ 'crm.quote_led_mode': false })))).toEqual(['open-calendar', 'open-opportunities']);
  });

  it('judges the flags on every read, not from the cached snapshot', async () => {
    let flags: SurfaceFlags = { 'crm.quote_led_mode': false };
    const svc = service(async () => flags);
    expect(await ids(svc)).toEqual(['open-calendar', 'open-opportunities']);
    flags = { 'crm.quote_led_mode': true };
    expect(await ids(svc)).toEqual(['open-calendar', 'open-quotes-board']);
    expect(svc.stats.cacheHits).toBe(1);
  });

  it('judges a missing flag by its default: the equals-false action is served, the equals-true one hidden', async () => {
    expect(await ids(service(async () => ({})))).toEqual(['open-calendar', 'open-opportunities']);
  });

  it('judges every flag by its default when no reader is wired', async () => {
    expect(await ids(service(undefined))).toEqual(['open-calendar', 'open-opportunities']);
  });

  it('judges every flag by its default when the read fails, and logs the full error', async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    const svc = service(async () => {
      throw new Error('settings down');
    }, log);
    expect(await ids(svc)).toEqual(['open-calendar', 'open-opportunities']);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('settings down'));
  });

  it.each([
    [{ 'crm.quote_led_mode': true }, ['as-text']],
    [{ 'crm.quote_led_mode': false }, []],
    [{}, []],
  ] as const)('reads a condition stored as text, and hides an action whose condition is malformed (flags %j)', async (flags, expected) => {
    const svc = new AdminActionsService({
      em: () =>
        ({
          execute: async () => [
            row('as-text', JSON.stringify({ code: 'crm.quote_led_mode', equals: true })),
            row('malformed', { code: 'crm.quote_led_mode' }),
            row('malformed-text', '{not json'),
          ],
        }) as unknown as EntityManager,
      i18nService: i18n,
      permissionService: permissions,
      surfaceFlags: { read: async () => flags },
    });
    expect(await ids(svc)).toEqual(expected);
  });

  it('does not read the flags when no action is conditioned', async () => {
    const read = vi.fn(async () => ({}));
    const svc = new AdminActionsService({
      em: () => ({ execute: async () => [row('open-calendar')] }) as unknown as EntityManager,
      i18nService: i18n,
      permissionService: permissions,
      surfaceFlags: { read },
    });
    expect(await ids(svc)).toEqual(['open-calendar']);
    expect(read).not.toHaveBeenCalled();
  });
});
