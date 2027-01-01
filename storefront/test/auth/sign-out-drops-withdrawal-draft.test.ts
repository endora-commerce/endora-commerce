import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #905 — the withdrawal draft holds the consumer's name, address and account number for its 30
 * minutes, in a cookie of one order's withdrawal pages. It ends with the session: sign-out removes it
 * at the path the shop-wide marker names, and the marker with it.
 */

const jar = vi.hoisted(() => ({ values: new Map<string, string>(), deleted: [] as unknown[] }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.values.has(name) ? { name, value: jar.values.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.values.set(name, value),
    delete: (what: string | { name: string; path?: string }) => {
      jar.deleted.push(what);
      jar.values.delete(typeof what === 'string' ? what : what.name);
    },
  }),
}));
vi.mock('../../lib/api/auth', () => ({ logoutCustomer: async () => undefined }));
vi.mock('../../lib/api/quick-order-preview', () => ({ clearQuickOrderPreview: async () => undefined }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  localizedPath: async (path: string) => path,
}));

const { signOutAction } = await import('../../lib/actions/sign-out');

const FORM = '/pl/orders/0f0e0d0c-0b0a-4908-8706-050403020100/withdraw';

beforeEach(() => {
  jar.values.clear();
  jar.deleted.length = 0;
  jar.values.set('b2b_session', 'session-cookie');
});

describe('sign-out and the withdrawal draft (#905)', () => {
  it('removes the draft where the marker says it is, and the marker', async () => {
    jar.values.set('withdrawal_draft_at', encodeURIComponent(FORM));
    await expect(signOutAction()).rejects.toThrow('redirect /login');
    expect(jar.deleted).toContainEqual({ name: 'withdrawal_draft', path: FORM });
    expect(jar.deleted).toContainEqual('withdrawal_draft_at');
  });

  it('removes nothing at a path that is not a withdrawal’s', async () => {
    jar.values.set('withdrawal_draft_at', encodeURIComponent('/account'));
    await expect(signOutAction()).rejects.toThrow('redirect /login');
    expect(jar.deleted.filter((d) => typeof d === 'object')).toEqual([]);
    expect(jar.deleted).toContainEqual('withdrawal_draft_at');
  });

  it('signs out as before without a draft', async () => {
    await expect(signOutAction()).rejects.toThrow('redirect /login');
    expect(jar.deleted.filter((d) => typeof d === 'object')).toEqual([]);
    expect(jar.values.has('b2b_session')).toBe(false);
  });
});
