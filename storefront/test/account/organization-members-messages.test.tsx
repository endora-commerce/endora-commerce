import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import { StorefrontApiError } from '../../lib/api/client';
import { visibleText } from './i18n/text';

/**
 * Issue #740 — what `/organization/members` says after one of its server
 * actions, and where that sentence comes from.
 *
 * **A code travels, never a sentence** (the rule of
 * `lib/account/organization-roles.ts` and `lib/account/org-cart-approval.ts`):
 * an action's redirect is a URL anyone can craft, so the page names a code it
 * knows in its own language and reads anything else as the generic failure.
 * The success notice names no e-mail address either — the address was in the
 * URL, so a crafted link could have put any text there too.
 */

const R_ADMIN = '00000000-0000-4000-8000-0000000000a1';
const R_MEMBER = '00000000-0000-4000-8000-0000000000b1';

let locale = 'en-US';
let failure: Error | null = null;
let pending: unknown[] = [];

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'session',
  getAnonCartCookie: async () => null,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale, ctx: { locale } }),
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
      organizationRole: { id: R_ADMIN, kind: 'administrator', name: 'Administrator' },
      permissions: [],
    },
    organization: { id: 'org-1', name: 'Acme', isPersonal: false },
    impersonation: null,
  }),
}));

const mutation = async (): Promise<unknown> => {
  if (failure) throw failure;
  return undefined;
};

// `specs/191-membership-join-requests/` — the members read with its join-request count, through
// the organization mock's `listMembers`; no request waits and none was decided.
vi.mock('../../lib/api/join-requests', () => ({
  listMembersWithJoinRequestCount: async (...args: unknown[]) => ({
    members: await (
      (await import('../../lib/api/organization')) as unknown as { listMembers: (...a: unknown[]) => Promise<unknown[]> }
    ).listMembers(...args),
    pendingJoinRequestCount: 0,
  }),
  listCompanyJoinRequests: async () => ({ data: [], meta: { page: 1, pageSize: 1, total: 0 } }),
  getMyJoinRequest: async () => null,
}));
vi.mock('../../lib/api/organization', () => ({
  listMembers: async () => [],
  listPendingInvitations: async () => pending,
  listRoles: async () => [
    { id: R_ADMIN, kind: 'administrator', name: 'Administrator' },
    { id: R_MEMBER, kind: 'member', name: 'Member' },
  ],
  inviteMember: mutation,
  changeMemberRole: mutation,
  removeMember: mutation,
  revokeInvitation: mutation,
}));

const { default: MembersPage } = await import('../../app/(account)/organization/members/page');
const { inviteAction, changeRoleAction, removeAction, revokeAction } = await import(
  '../../app/(account)/organization/members/actions'
);

async function text(searchParams: Record<string, string>): Promise<string> {
  const tree = await MembersPage({ searchParams: Promise.resolve(searchParams) });
  return visibleText(renderToString(<>{tree as ReactNode}</>));
}

async function html(searchParams: Record<string, string>): Promise<string> {
  const tree = await MembersPage({ searchParams: Promise.resolve(searchParams) });
  return renderToString(<>{tree as ReactNode}</>);
}

async function redirectOf(action: (data: FormData) => Promise<void>, data: FormData): Promise<string> {
  try {
    await action(data);
  } catch (err) {
    return (err as Error).message.replace(/^redirect /, '');
  }
  throw new Error('expected the action to redirect');
}

function form(entries: Array<[string, string]>): FormData {
  const data = new FormData();
  for (const [k, v] of entries) data.append(k, v);
  return data;
}

beforeEach(() => {
  locale = 'en-US';
  failure = null;
  pending = [];
});

describe('a crafted ?error= never reaches the page (issue #740)', () => {
  it.each([
    ['a sentence', 'QA 170: dowolny tekst z linku'],
    ['markup', '<b>Your account is locked</b> call +48 000 000 000'],
    ['an unknown code', 'SOMETHING_ELSE'],
    ['an inherited property name', 'constructor'],
  ])('%s renders the generic failure instead', async (_name, crafted) => {
    const out = await text({ error: crafted });
    expect(out).not.toContain(crafted);
    expect(out).not.toContain('Your account is locked');
    expect(out).toContain('Something went wrong. Try again.');
  });

  it('an empty ?error= renders no error at all', async () => {
    const out = await text({ error: '' });
    expect(out).not.toContain('Something went wrong');
  });
});

describe('each known code renders its sentence, in English and Polish', () => {
  it.each([
    [
      'EMAIL_ALREADY_IN_ORGANIZATION',
      'This e-mail address already belongs to a member of your organization or has a pending invitation.',
      'Ten adres e-mail należy już do członka Twojej organizacji albo czeka na niego zaproszenie.',
    ],
    [
      'EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION',
      'This e-mail address belongs to a member of another organization.',
      'Ten adres e-mail należy do członka innej organizacji.',
    ],
    [
      'CANNOT_DEMOTE_LAST_ADMIN',
      'This member is your organization’s only administrator, so their role cannot be changed.',
      'Ten członek jest jedynym administratorem Twojej organizacji, więc nie można zmienić jego roli.',
    ],
    [
      'CANNOT_REMOVE_LAST_ADMIN',
      'This member is your organization’s only administrator, so they cannot be removed.',
      'Ten członek jest jedynym administratorem Twojej organizacji, więc nie można go usunąć.',
    ],
    [
      'CANNOT_REVOKE_LAST_ADMIN_INVITE',
      'Your organization has no active administrator, so its only pending administrator invitation cannot be revoked.',
      'Twoja organizacja nie ma aktywnego administratora, więc nie można cofnąć jej jedynego oczekującego zaproszenia dla administratora.',
    ],
    [
      'NOT_FOUND',
      'This member, invitation or role no longer exists. Reload the page and try again.',
      'Ten członek, zaproszenie lub rola już nie istnieje. Odśwież stronę i spróbuj ponownie.',
    ],
    [
      'FORBIDDEN',
      'Only the organization’s administrators can manage members.',
      'Członkami mogą zarządzać tylko administratorzy organizacji.',
    ],
    ['VALIDATION_FAILED', 'Check the e-mail address and try again.', 'Sprawdź adres e-mail i spróbuj ponownie.'],
    // Issue #1407 — a personal (individual) account's invitation is refused
    // `422 ORGANIZATION_PERSONAL`; it read "Could not send the invitation.".
    [
      'ORGANIZATION_PERSONAL',
      'Your account is a personal (individual) one, so it cannot invite members.',
      'Twoje konto jest osobiste (indywidualne), dlatego nie może zapraszać członków.',
    ],
    // Issue #2211 — a role change or a removal refused because another change
    // to the member landed while it waited (`409 VERSION_CONFLICT`).
    [
      'VERSION_CONFLICT',
      'This member was changed by someone else in the meantime. Reload the page and try again.',
      'Ten członek został w międzyczasie zmieniony przez kogoś innego. Odśwież stronę i spróbuj ponownie.',
    ],
    ['INVITE_FAILED', 'Could not send the invitation.', 'Nie udało się wysłać zaproszenia.'],
    ['ROLE_FAILED', 'Could not change the role.', 'Nie udało się zmienić roli.'],
    ['REMOVE_FAILED', 'Could not remove the member.', 'Nie udało się usunąć członka organizacji.'],
    ['REVOKE_FAILED', 'Could not revoke the invitation.', 'Nie udało się cofnąć zaproszenia.'],
    ['FAILED', 'Something went wrong. Try again.', 'Coś poszło nie tak. Spróbuj ponownie.'],
  ])('%s', async (code, en, pl) => {
    expect(await text({ error: code })).toContain(en);
    locale = 'pl-PL';
    expect(await text({ error: code })).toContain(pl);
  });
});

describe('the success notice echoes nothing from the URL', () => {
  it('names no e-mail address, whatever ?email= carries', async () => {
    const en = await text({ status: 'invited', email: 'phish@evil.example' });
    expect(en).toContain('Invitation sent.');
    expect(en).not.toContain('phish@evil.example');
    locale = 'pl-PL';
    const pl = await text({ status: 'invited', email: 'phish@evil.example' });
    expect(pl).toContain('Zaproszenie zostało wysłane.');
    expect(pl).not.toContain('phish@evil.example');
  });
});

describe('a removed member is confirmed on the page (issue #1178)', () => {
  it('reads ?status=removed in English and Polish', async () => {
    expect(await text({ status: 'removed' })).toContain('Member removed.');
    locale = 'pl-PL';
    expect(await text({ status: 'removed' })).toContain('Członek organizacji został usunięty.');
  });
});

describe('the actions redirect with a code, never a sentence or an address', () => {
  const invite = () => redirectOf(inviteAction, form([['email', 'ola@acme.example'], ['roleId', R_MEMBER]]));
  const changeRole = () => redirectOf(changeRoleAction, form([['memberId', 'acc-2'], ['roleId', R_MEMBER]]));
  const remove = () => redirectOf(removeAction, form([['memberId', 'acc-2']]));
  const revoke = () => redirectOf(revokeAction, form([['invitationId', 'inv-1']]));

  it('a removal redirects with ?status=removed and nothing else (issue #1178)', async () => {
    expect(await remove()).toBe('/organization/members?status=removed');
  });

  it('a sent invitation redirects without the invitee’s address', async () => {
    const to = await invite();
    expect(to).toBe('/organization/members?status=invited');
    expect(to).not.toContain('ola');
  });

  it.each([
    ['invite', invite, 'EMAIL_ALREADY_IN_ORGANIZATION'],
    ['invite', invite, 'ORGANIZATION_PERSONAL'],
    ['changeRole', changeRole, 'CANNOT_DEMOTE_LAST_ADMIN'],
    ['remove', remove, 'CANNOT_REMOVE_LAST_ADMIN'],
    ['changeRole', changeRole, 'VERSION_CONFLICT'],
    ['remove', remove, 'VERSION_CONFLICT'],
    ['revoke', revoke, 'CANNOT_REVOKE_LAST_ADMIN_INVITE'],
  ])('%s carries the API’s code when the page can name it', async (_name, run, code) => {
    failure = new StorefrontApiError(409, code, 'Some backend sentence the page must not show.');
    expect(await run()).toBe(`/organization/members?error=${code}`);
  });

  it.each([
    ['invite', invite, 'INVITE_FAILED'],
    ['changeRole', changeRole, 'ROLE_FAILED'],
    ['remove', remove, 'REMOVE_FAILED'],
    ['revoke', revoke, 'REVOKE_FAILED'],
  ])('%s carries its own failure code for an unknown API code or a transport error', async (_name, run, code) => {
    failure = new StorefrontApiError(500, 'INTERNAL_ERROR', 'Database exploded.');
    expect(await run()).toBe(`/organization/members?error=${code}`);
    failure = new Error('fetch failed');
    expect(await run()).toBe(`/organization/members?error=${code}`);
  });
});

describe('revoking a pending invitation asks first (issue #1214)', () => {
  const invitation = {
    id: 'inv-7',
    organizationId: 'org-1',
    email: 'anna@acme.example',
    organizationRole: { id: R_MEMBER, kind: 'member', name: 'Member' },
    invitedByCustomerAccountId: 'acc-1',
    expiresAt: '2026-11-21T10:00:00.000Z',
    createdAt: '2026-11-14T10:00:00.000Z',
  };

  async function html(): Promise<string> {
    const tree = await MembersPage({ searchParams: Promise.resolve({}) });
    return renderToString(<>{tree as ReactNode}</>);
  }

  it('opens a confirmation naming the invitee instead of posting from the row', async () => {
    pending = [invitation];
    const out = await html();
    expect(out).not.toMatch(/<button type="submit"[^>]*>Revoke<\/button>/);
    expect(out).not.toContain('name="invitationId"');
    expect(out).toMatch(
      /<button type="button"[^>]*aria-haspopup="dialog"[^>]*class="btn btn--outline btn--sm min-h-touch border-bad text-bad"[^>]*>Revoke<\/button>/,
    );
    const dialog = /<dialog\b[^>]*role="alertdialog"[\s\S]*?<\/dialog>/.exec(out)?.[0] ?? '';
    expect(dialog).toContain('Revoke this invitation?');
    expect(dialog).toContain('<strong>anna@acme.example</strong>');
  });

  it('speaks Polish on a Polish page', async () => {
    pending = [invitation];
    locale = 'pl-PL';
    const out = await html();
    expect(out).toContain('Cofnąć to zaproszenie?');
    expect(out).toMatch(/>Cofnij zaproszenie<\/button>/);
  });
});

// Issue #3384 (7) — saving a member's new role showed no confirmation.
describe('a changed role is confirmed on the page', () => {
  it('redirects with ?status=role_changed', async () => {
    expect(await redirectOf(changeRoleAction, form([['memberId', 'acc-2'], ['roleId', R_MEMBER]]))).toBe(
      '/organization/members?status=role_changed',
    );
  });

  it('announces it as a status', async () => {
    expect(await html({ status: 'role_changed' })).toMatch(/<p[^>]*role="status"[^>]*>Role changed\.<\/p>/);
  });

  it('reads ?status=role_changed in English and Polish', async () => {
    expect(await text({ status: 'role_changed' })).toContain('Role changed.');
    locale = 'pl-PL';
    expect(await text({ status: 'role_changed' })).toContain('Rola została zmieniona.');
  });
});
