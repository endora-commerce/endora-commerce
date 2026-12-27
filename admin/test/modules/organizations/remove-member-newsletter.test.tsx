import { createRef } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3115 — the dialog that removes a member asks whether the newsletter should stop too, as
 * the one that deletes a customer does. `organizations` hosts `organization.member.remove.choices`
 * and names no contributor; the question is `newsletter`'s real contribution.
 */

const getSpy = vi.fn();
const writes: string[] = [];
const refused = { delete: false, unsubscribe: false };

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (path: string) => {
        writes.push(`POST ${path}`);
        return refused.unsubscribe ? Promise.reject(new Error('no')) : Promise.resolve({ data: {} });
      },
      delete: (path: string) => {
        writes.push(`DELETE ${path}`);
        return refused.delete
          ? Promise.reject(new actual.ApiError(409, { error: { code: 'CANNOT_REMOVE_LAST_ADMIN', message: 'The last one stays.' } } as never))
          : Promise.resolve(undefined);
      },
    },
  };
});

const { RemoveMemberDialog } = await import(
  '../../../../packages/modules/organizations/src/admin/components/RemoveMemberDialog'
);
const newsletter = await import('../../../../packages/modules/newsletter/src/admin/index');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const words = {
  organizations: read('../packages/modules/organizations/i18n/en.json'),
  newsletter: read('../packages/modules/newsletter/i18n/en.json'),
  core: read('../packages/modules/_i18n/i18n/en.json'),
};
const own = (key: string): string => words.organizations[key]!;
const QUESTION = words.newsletter['customerDelete.label']!;

const MEMBER_ID = '00000000-0000-4000-8000-0000000000b1';
const REMOVAL = `DELETE /api/v1/admin/organizations/org-1/members/${MEMBER_ID}`;
const UNSUBSCRIBE = 'POST /api/v1/admin/newsletter/subscribers/s1/unsubscribe';

const onCancel = vi.fn();
const onRemoved = vi.fn();
let owned: Array<Record<string, unknown>>;

beforeEach(() => {
  writes.length = 0;
  refused.delete = false;
  refused.unsubscribe = false;
  owned = [{ id: 's1', status: 'active' }];
  onCancel.mockReset();
  onRemoved.mockReset();
  getSpy.mockReset().mockImplementation((path: string) =>
    path === `/api/v1/admin/newsletter/accounts/${MEMBER_ID}/subscriptions`
      ? Promise.resolve({ data: { owned, sameAddress: null } })
      : Promise.resolve({ data: { version: 3 } }),
  );
});

function open(options: { permissions?: string[]; present?: string[] } = {}): void {
  renderWithI18n(
    withSession(
      <MemoryRouter>
        <RemoveMemberDialog
          organizationId="org-1"
          organizationName="Acme"
          member={{ id: MEMBER_ID, email: 'bea@acme.test' }}
          onCancel={onCancel}
          onRemoved={onRemoved}
          finalFocusRef={createRef<HTMLElement>()}
        />
      </MemoryRouter>,
      {
        session: adminSession({
          permissions: options.permissions ?? ['customers:read', 'customers:manage', 'newsletter:read', 'newsletter:write'],
        }),
        presence: modulePresence({ present: options.present ?? ['organizations', 'newsletter'] }),
        contributions: [{ moduleId: 'newsletter', contributions: newsletter.contributions }],
      },
    ),
    words,
  );
}

const confirm = (key = 'members.remove.confirm') => userEvent.click(screen.getByRole('button', { name: own(key) }));

describe('removing a member and their newsletter subscription (issue #3115)', () => {
  it('asks with the box ticked, and unsubscribes after the removal', async () => {
    open();
    expect(await screen.findByRole('checkbox', { name: QUESTION })).toBeChecked();
    await confirm();
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(writes).toEqual([REMOVAL, UNSUBSCRIBE]);
  });

  it('removes the member only, where the operator clears the box', async () => {
    open();
    await userEvent.click(await screen.findByRole('checkbox', { name: QUESTION }));
    await confirm();
    await waitFor(() => expect(onRemoved).toHaveBeenCalled());
    expect(writes).toEqual([REMOVAL]);
  });

  it.each([
    ['the member has no subscription', { none: true }],
    ['the operator may not unsubscribe', { permissions: ['customers:manage', 'newsletter:read'] }],
    ['the newsletter is off', { present: ['organizations'] }],
  ])('asks nothing where %s', async (_case, options) => {
    if ('none' in options) owned = [];
    open(options as Parameters<typeof open>[0]);
    await confirm();
    await waitFor(() => expect(onRemoved).toHaveBeenCalled());
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(writes).toEqual([REMOVAL]);
  });

  it('unsubscribes nobody where the removal is refused, and says why', async () => {
    refused.delete = true;
    open();
    await screen.findByRole('checkbox', { name: QUESTION });
    await confirm();
    expect(await screen.findByText('The last one stays.')).toBeInTheDocument();
    expect(writes).toEqual([REMOVAL]);
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it('says that the member is removed where only the unsubscribe failed, and tries that again', async () => {
    refused.unsubscribe = true;
    open();
    await screen.findByRole('checkbox', { name: QUESTION });
    await confirm();
    expect(await screen.findByText(own('members.remove.partial.message'))).toBeInTheDocument();
    refused.unsubscribe = false;
    await userEvent.click(screen.getByRole('button', { name: words.core['common.action.retry']! }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalled());
    expect(writes).toEqual([REMOVAL, UNSUBSCRIBE, UNSUBSCRIBE]);
  });
});
