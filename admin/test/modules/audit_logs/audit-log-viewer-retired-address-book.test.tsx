import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Bundle, SupportedAdminLanguage } from '@endora-commerce/admin-kit/i18n';
import en from '../../../../packages/modules/audit_logs/i18n/en.json';
import pl from '../../../../packages/modules/audit_logs/i18n/pl.json';
import { passthroughBundle, renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * `specs/173-b2c-address-book-merge/` release 2 — the personal address book's
 * table and code are gone, and the audit entries written about its rows stay.
 * A history read of one of them — the record history the viewer opens with
 * `objectType=customer_address&objectId=…` — still renders: each entry with its
 * action and object type, and its recorded state behind *Details*. Nothing in
 * the viewer reaches for the removed table or module code.
 *
 * The rows are what the platform wrote: a pre-0.110.0 `customer_address.create`
 * and the release-1 job's `merge`, `merge_refused`, `erased` and the retention
 * sweep's `anonymized`.
 */

const get = vi.fn(async (_url: string) => ({ data: ROWS as unknown[] }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => get(...(args as [string])),
      post: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const ROW_ID = '00000000-0000-4000-8000-000000000762';
const ACCOUNT = '00000000-0000-4000-8000-0000000000a1';
const MOVED_TO = '00000000-0000-4000-8000-0000000007a2';

function entry(n: number, action: string, before: unknown, after: unknown, actor: string | null) {
  return {
    id: `00000000-0000-4000-8000-00000000000${n}`,
    actorAdminUserId: null,
    actorName: null,
    actorEmail: null,
    actorCustomerAccountId: actor,
    actorCustomerLabel: null,
    impersonatedCustomerAccountId: null,
    actedAt: `2026-11-0${n}T10:00:00.000Z`,
    action,
    actionModuleId: 'core',
    objectType: 'customer_address',
    objectId: ROW_ID,
    stateBefore: before,
    stateAfter: after,
    ipAddress: null,
    userAgent: null,
    requestId: `req-${n}`,
  };
}

const ROWS = [
  entry(5, 'customer_address.anonymized', { kind: 'delivery', wasDeleted: true }, { anonymizedAt: '2026-11-05T10:00:00.000Z' }, null),
  entry(4, 'customer_address.erased', { kind: 'delivery' }, { erasedAt: '2026-11-04T10:00:00.000Z' }, null),
  entry(3, 'customer_address.merge_refused', { kind: 'delivery' }, { mergeRefusal: 'DICTIONARY_ENTRY_INACTIVE' }, null),
  entry(2, 'customer_address.merge', { kind: 'delivery' }, { mergedIntoAddressId: MOVED_TO, deduplicated: false, wasDefault: true }, null),
  entry(1, 'customer_address.create', null, { customerAccountId: ACCOUNT, kind: 'delivery' }, ACCOUNT),
];

async function mount(language: SupportedAdminLanguage): Promise<void> {
  const { default: AuditLogViewer } = await import('../../../../packages/modules/audit_logs/src/admin/pages/AuditLogViewer');
  const bundle: Bundle = {
    ...passthroughBundle('core', ['auditLog.action.detail', 'auditLog.detail.before', 'auditLog.detail.after']),
    audit_logs: language === 'pl' ? (pl as Record<string, string>) : (en as Record<string, string>),
  };
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/audit-log?objectType=customer_address&objectId=${ROW_ID}`]}>
        <Routes>
          <Route path="/audit-log" element={<AuditLogViewer />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['audit_logs'] }) },
    ),
    bundle,
    { language },
  );
  await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(ROWS.length + 1));
}

describe.each(['en', 'pl'] as const)('audit-log viewer — entries about retired personal-book rows (%s)', (language) => {
  beforeEach(() => {
    get.mockClear();
  });

  it('lists every entry by its action and object', async () => {
    await mount(language);
    const url = decodeURIComponent(get.mock.calls[0]![0]);
    expect(url).toContain('filter[objectType]=customer_address');
    expect(url).toContain(`filter[objectId]=${ROW_ID}`);
    for (const row of ROWS) expect(screen.getAllByText(row.action).length).toBeGreaterThan(0);
  });

  it('shows the recorded state of the move behind Details', async () => {
    await mount(language);
    const details = screen.getAllByRole('button', { name: 'auditLog.action.detail' });
    expect(details).toHaveLength(ROWS.length);
    fireEvent.click(details[3]!);
    const after = screen.getByText('auditLog.detail.after').parentElement!.querySelector('pre')!;
    expect(after).toHaveTextContent('"mergedIntoAddressId":');
    expect(after).toHaveTextContent(`"${MOVED_TO}"`);
    expect(after).toHaveTextContent('"wasDefault":');
  });
});
