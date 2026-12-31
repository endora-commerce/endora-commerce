import { createHash } from 'node:crypto';
import {
  ERROR_CODES,
  IMPERSONATION_HANDOFF_TTL_SECONDS,
  type AuthResolvedSession,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { describe, expect, it, vi } from 'vitest';
import { ImpersonationHandoffService, type ImpersonationHandoffStore } from './impersonation-handoff.js';

/**
 * Issue #3912 — the support session reaches a storefront served from another
 * host than the API through a single-use code the storefront redeems on its own
 * host (the pattern of the federated sign-in, #1279).
 *
 * The code is single-use, expires, is bound to the administrator, the customer
 * and the sales channel it was issued for, is stored only as its digest, and
 * the session it carries is not readable from the store without it.
 */

const ADMIN_ID = '00000000-0000-4000-8000-000000391201';
const CUSTOMER_ID = '00000000-0000-4000-8000-000000391202';
const SESSION_ID = '00000000-0000-4000-8000-000000391203';
const CHANNEL_A = '00000000-0000-4000-8000-000000391204';
const CHANNEL_B = '00000000-0000-4000-8000-000000391205';
const COOKIE = `${SESSION_ID}.raw-session-token-of-the-support-session`;
const EXPIRES = new Date('2027-01-01T12:00:00.000Z');

function fakeRedis() {
  const entries = new Map<string, { value: string; ttl: number }>();
  const store: ImpersonationHandoffStore = {
    set: vi.fn(async (key: string, value: string, _mode: 'EX', seconds: number) => {
      entries.set(key, { value, ttl: seconds });
      return 'OK';
    }),
    getdel: vi.fn(async (key: string) => {
      const entry = entries.get(key);
      entries.delete(key);
      return entry?.value ?? null;
    }),
  };
  return { store, entries };
}

function build(options: { permissions?: string[]; restricted?: boolean; session?: AuthResolvedSession | null } = {}) {
  const { store, entries } = fakeRedis();
  let now = Date.parse('2027-01-01T10:00:00.000Z');
  const warn = vi.fn();
  const info = vi.fn();
  const permissions = { listPermissions: vi.fn(async () => options.permissions ?? ['customers:impersonate']) };
  const loadSession = vi.fn(async (): Promise<AuthResolvedSession | null> =>
    options.session === undefined
      ? {
          kind: 'impersonation',
          session: {
            id: SESSION_ID,
            kind: 'impersonation',
            customerAccountId: CUSTOMER_ID,
            adminUserId: null,
            impersonatorAdminUserId: ADMIN_ID,
            expiresAt: EXPIRES,
          } as AuthResolvedSession['session'],
        }
      : options.session,
  );
  const service = new ImpersonationHandoffService({
    store,
    storefrontOriginFor: async (channelId) =>
      channelId === CHANNEL_B ? 'https://shop-b.example.test/' : 'https://shop.example.test',
    sessions: { loadSession },
    permissions,
    restriction: { isRestricted: async () => options.restricted ?? false },
    log: { warn, info },
    now: () => now,
  });
  const issue = (salesChannelId: string | null = CHANNEL_A) =>
    service.issue({
      adminUserId: ADMIN_ID,
      customerAccountId: CUSTOMER_ID,
      sessionId: SESSION_ID,
      cookieValue: COOKIE,
      salesChannelId,
    });
  const codeOf = (url: string): string => new URL(url).searchParams.get('code')!;
  return {
    service,
    issue,
    codeOf,
    entries,
    store,
    warn,
    info,
    permissions,
    loadSession,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  const error = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(HttpError);
  const http = error as HttpError;
  expect(http.statusCode).toBe(400);
  expect(http.code).toBe(ERROR_CODES.IMPERSONATION_HANDOFF_INVALID);
  return http;
}

describe('ImpersonationHandoffService (issue #3912)', () => {
  it('points the link at the configured storefront of the start channel, with a fresh code', async () => {
    const t = build();
    const a = await t.issue(CHANNEL_A);
    const b = await t.issue(CHANNEL_B);
    expect(a.url).toMatch(
      new RegExp(`^https://shop\\.example\\.test/auth/impersonation/complete\\?code=[A-Za-z0-9_-]{43}&customer=${CUSTOMER_ID}$`),
    );
    expect(b.url).toMatch(/^https:\/\/shop-b\.example\.test\/auth\/impersonation\/complete\?code=/);
    expect(t.codeOf(a.url)).not.toBe(t.codeOf(b.url));
    expect(a.expiresAt.getTime()).toBe(Date.parse('2027-01-01T10:00:00.000Z') + IMPERSONATION_HANDOFF_TTL_SECONDS * 1000);
  });

  it('stores the code only as its digest, the session sealed, and lets Redis expire it', async () => {
    const t = build();
    const code = t.codeOf((await t.issue()).url);
    const [key, entry] = [...t.entries][0]!;
    expect(key).toBe(`admin_users:impersonation:handoff:${createHash('sha256').update(code).digest('hex')}`);
    expect(entry.ttl).toBe(IMPERSONATION_HANDOFF_TTL_SECONDS);
    expect(entry.value).not.toContain(code);
    expect(entry.value).not.toContain('raw-session-token');
  });

  it('redeems once, on the channel it was issued for, into the support session', async () => {
    const t = build();
    const code = t.codeOf((await t.issue()).url);
    await expect(t.service.redeem({ code, salesChannelId: CHANNEL_A })).resolves.toEqual({
      cookieValue: COOKIE,
      expiresAt: EXPIRES,
    });
    expect(t.permissions.listPermissions).toHaveBeenCalledWith(ADMIN_ID);
  });

  it('refuses a second use', async () => {
    const t = build();
    const code = t.codeOf((await t.issue()).url);
    await t.service.redeem({ code, salesChannelId: CHANNEL_A });
    await refusal(t.service.redeem({ code, salesChannelId: CHANNEL_A }));
  });

  it('refuses after expiry', async () => {
    const t = build();
    const code = t.codeOf((await t.issue()).url);
    t.advance(IMPERSONATION_HANDOFF_TTL_SECONDS * 1000 + 1);
    await refusal(t.service.redeem({ code, salesChannelId: CHANNEL_A }));
  });

  it("refuses on another channel's storefront, and the code is used up by the attempt", async () => {
    const t = build();
    const code = t.codeOf((await t.issue(CHANNEL_A)).url);
    await refusal(t.service.redeem({ code, salesChannelId: CHANNEL_B }));
    await refusal(t.service.redeem({ code, salesChannelId: CHANNEL_A }));
  });

  it('refuses once the administrator lost the permission', async () => {
    const t = build({ permissions: ['customers:read'] });
    const code = t.codeOf((await t.issue()).url);
    await refusal(t.service.redeem({ code, salesChannelId: CHANNEL_A }));
  });

  it('accepts the full-access role', async () => {
    const t = build({ permissions: ['*'] });
    const code = t.codeOf((await t.issue()).url);
    await expect(t.service.redeem({ code, salesChannelId: CHANNEL_A })).resolves.toMatchObject({ cookieValue: COOKIE });
  });

  it('refuses once the administrator became restricted in product visibility', async () => {
    const t = build({ restricted: true });
    const code = t.codeOf((await t.issue()).url);
    await refusal(t.service.redeem({ code, salesChannelId: CHANNEL_A }));
  });

  it('refuses a session that was ended in the meantime', async () => {
    const t = build({ session: null });
    const code = t.codeOf((await t.issue()).url);
    await refusal(t.service.redeem({ code, salesChannelId: CHANNEL_A }));
  });

  it('refuses a session that is not the one issued for this administrator and customer', async () => {
    const t = build({
      session: {
        kind: 'impersonation',
        session: {
          id: SESSION_ID,
          kind: 'impersonation',
          customerAccountId: '00000000-0000-4000-8000-000000391299',
          adminUserId: null,
          impersonatorAdminUserId: ADMIN_ID,
          expiresAt: EXPIRES,
        } as AuthResolvedSession['session'],
      },
    });
    const code = t.codeOf((await t.issue()).url);
    await refusal(t.service.redeem({ code, salesChannelId: CHANNEL_A }));
  });

  it('refuses a code never issued', async () => {
    const t = build();
    await refusal(t.service.redeem({ code: 'x'.repeat(43), salesChannelId: CHANNEL_A }));
  });

  it('never logs the code or the session', async () => {
    const t = build({ permissions: [] });
    const code = t.codeOf((await t.issue()).url);
    await refusal(t.service.redeem({ code, salesChannelId: CHANNEL_A }));
    const ok = build();
    const okCode = ok.codeOf((await ok.issue()).url);
    await ok.service.redeem({ code: okCode, salesChannelId: CHANNEL_A });
    const logged = JSON.stringify([t.warn.mock.calls, t.info.mock.calls, ok.warn.mock.calls, ok.info.mock.calls]);
    expect(t.warn).toHaveBeenCalled();
    expect(logged).not.toContain(code);
    expect(logged).not.toContain(okCode);
    expect(logged).not.toContain('raw-session-token');
  });
});
