import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';

/**
 * Issue #3386 (1) — *Members* and *Join requests* looked the same whichever was open: both links
 * carried the same outline button class and only `aria-current` told them apart, which nothing
 * painted. They now stand in `.b2b-account__tabs`, whose rule paints the link marked current
 * (`company-pages-phone.css.test.ts`), so the look follows the semantics and cannot drift from it.
 */

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'session',
  getAnonCartCookie: async () => null,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: 'en-US', ctx: { locale: 'en-US' }, timeZone: 'Europe/Warsaw' }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: {
      id: 'acc-1',
      organizationRole: { id: 'r-admin', kind: 'administrator', name: 'Administrator' },
      permissions: [],
    },
    organization: { id: 'org-1', name: 'Acme', isPersonal: false },
    impersonation: null,
  }),
}));
vi.mock('../../lib/api/join-requests', () => ({
  listMembersWithJoinRequestCount: async () => ({
    members: [
      {
        id: 'acc-2',
        email: 'bartholomew.samplesworth@northwind-tools.example',
        firstName: 'Bartholomew',
        lastName: 'Samplesworth',
        organizationRole: { id: 'r-member', kind: 'member', name: 'Member' },
      },
    ],
    pendingJoinRequestCount: 2,
  }),
  listCompanyJoinRequests: async () => ({ data: [], meta: { page: 1, pageSize: 100, total: 0 } }),
  getMyJoinRequest: async () => null,
}));
vi.mock('../../lib/api/organization', () => ({
  listPendingInvitations: async () => [],
  listRoles: async () => [{ id: 'r-member', kind: 'member', name: 'Member' }],
}));

const { default: MembersPage } = await import('../../app/(account)/organization/members/page');

async function tabs(searchParams: Record<string, string>): Promise<string[]> {
  const html = renderToString(<>{(await MembersPage({ searchParams: Promise.resolve(searchParams) })) as ReactNode}</>);
  const nav = html.match(/<nav[^>]*class="b2b-account__tabs"[^>]*>([\s\S]*?)<\/nav>/);
  expect(nav, 'the tabs stand in .b2b-account__tabs').not.toBeNull();
  return [...nav![1]!.matchAll(/<a [^>]*>/g)].map((m) => m[0]);
}

describe('members screen tabs (issue #3386)', () => {
  it('marks Members as the open tab on the members list, and only it', async () => {
    const [members, requests] = await tabs({});
    expect(members).toContain('aria-current="page"');
    expect(requests).not.toContain('aria-current');
  });

  it('marks Join requests as the open tab on its own list, and only it', async () => {
    const [members, requests] = await tabs({ tab: 'join-requests' });
    expect(members).not.toContain('aria-current');
    expect(requests).toContain('aria-current="page"');
  });

  it('puts the e-mail under the name, so on a phone the role is a shorter scroll away (point 3)', async () => {
    const html = renderToString(<>{(await MembersPage({ searchParams: Promise.resolve({}) })) as ReactNode}</>);
    const head = html.slice(html.indexOf('<thead>'), html.indexOf('</thead>'));
    expect([...head.matchAll(/<th>([^<]*)<\/th>/g)].map((m) => m[1])).toEqual(['Person', 'Role', 'Actions']);
    expect(html).toMatch(/Samplesworth<small class="[^"]*\[overflow-wrap:anywhere\][^"]*">bartholomew\.samplesworth@/);
  });

  it('keeps each tab at the 44px touch floor', async () => {
    for (const link of await tabs({})) expect(link).toMatch(/class="[^"]*\bmin-h-touch\b/);
  });
});
