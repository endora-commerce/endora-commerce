import { createRef, useEffect, type ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3998 — where a module's question before a delete could not be loaded, the note names that
 * module by its translated name (`module.name` in its own bundle), as the Modules screen does, and by
 * its id only when no bundle names it. Customers "delete" and Organizations "remove member" alike.
 */

vi.mock('@endora-commerce/admin-kit/zones', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/zones')>('@endora-commerce/admin-kit/zones');
  return {
    ...actual,
    // Every contribution failed to load: one of a module its bundle names, one of a module none does.
    AdminZone: ({ onSettled }: { onSettled?: (settled: { failed: readonly string[] }) => void }): ReactNode => {
      useEffect(() => onSettled?.({ failed: ['newsletter', 'gone_module'] }), [onSettled]);
      return null;
    },
  };
});

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: () => Promise.resolve({ data: [] }), post: vi.fn(), delete: vi.fn() } };
});

const { DeleteCustomerDialog } = await import('../../../../packages/modules/customers/src/admin/components/DeleteCustomerDialog');
const { RemoveMemberDialog } = await import('../../../../packages/modules/organizations/src/admin/components/RemoveMemberDialog');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const words = {
  customers: read('../packages/modules/customers/i18n/en.json'),
  organizations: read('../packages/modules/organizations/i18n/en.json'),
  core: read('../packages/modules/_i18n/i18n/en.json'),
  newsletter: { 'module.name': 'Newsletter' },
};
const inShell = (ui: ReactNode): ReactNode =>
  withSession(<>{ui}</>, {
    session: adminSession({ permissions: ['customers:read', 'customers:manage'] }),
    presence: modulePresence({ present: ['customers', 'organizations'] }),
  });
const sentence = (template: string): string => template.replace('{modules}', 'Newsletter, gone_module');

describe('the modules whose questions could not be loaded, by name (#3998)', () => {
  it('names them on the dialog that deletes a customer', async () => {
    renderWithI18n(
      inShell(<DeleteCustomerDialog customerId="c1" name="Bea" email="bea@acme.test" onCancel={vi.fn()} onDeleted={vi.fn()} />) as never,
      words,
    );
    expect(await screen.findByText(sentence(words.customers['detail.confirm.delete.questionsMissing']!))).toBeInTheDocument();
  });

  it('names them on the dialog that removes a member', async () => {
    renderWithI18n(
      inShell(
        <RemoveMemberDialog
          organizationId="org-1"
          organizationName="Acme"
          member={{ id: 'm1', email: 'bea@acme.test' }}
          onCancel={vi.fn()}
          onRemoved={vi.fn()}
          finalFocusRef={createRef<HTMLElement>()}
        />,
      ) as never,
      words,
    );
    expect(await screen.findByText(sentence(words.organizations['members.remove.questionsMissing']!))).toBeInTheDocument();
  });
});
