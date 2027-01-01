import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { passthroughBundle, renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import auditLogsEn from '../../../../packages/modules/audit_logs/i18n/en.json';
import auditLogsPl from '../../../../packages/modules/audit_logs/i18n/pl.json';

/**
 * Issue #2672 — the code a caller named itself with is the entry's own
 * `callerSource`, and the actor column shows it under the actor as
 * "Source: <code>". The label is neutral (PR #2717 review): the code is an
 * integration's, but also `self_service`, `import_export`, a moderation code or
 * a hook module's id. An entry that names no caller, and one from a server
 * that predates the field, show the actor alone. An older entry whose
 * after-state carries the code as `source` is shown as it is stored.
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

const OPPORTUNITY_ID = '00000000-0000-4000-8000-000000002672';
const ADMIN_ID = '00000000-0000-4000-8000-0000000000a1';

function row(id: string, patch: Record<string, unknown>): Record<string, unknown> {
  return {
    id,
    actorAdminUserId: null,
    actorName: null,
    actorEmail: null,
    actorCustomerAccountId: null,
    actorCustomerLabel: null,
    impersonatedCustomerAccountId: null,
    actedAt: '2026-12-17T10:00:00.000Z',
    action: 'crm.opportunity.create',
    actionModuleId: 'crm',
    objectType: 'crm_opportunity',
    objectId: OPPORTUNITY_ID,
    stateBefore: null,
    stateAfter: { source: 'manual' },
    ipAddress: null,
    userAgent: null,
    requestId: null,
    ...patch,
  };
}

const ROWS = [
  row('00000000-0000-4000-8000-000000000001', { callerSource: 'erp.sync' }),
  row('00000000-0000-4000-8000-000000000002', {
    actorAdminUserId: ADMIN_ID,
    actorName: 'Anna Admin',
    actorEmail: 'anna@example.com',
    callerSource: 'pim_connector',
  }),
  row('00000000-0000-4000-8000-000000000003', { callerSource: null }),
  // A server that predates the field sends no key.
  row('00000000-0000-4000-8000-000000000004', {}),
];

async function mount(): Promise<void> {
  const { default: AuditLogViewer } = await import('../../../../packages/modules/audit_logs/src/admin/pages/AuditLogViewer');
  const bundle = passthroughBundle('core', ['auditLog.actor.system', 'auditLog.column.actor']);
  bundle['audit_logs'] = { 'auditLog.actor.source': auditLogsEn['auditLog.actor.source'] };
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/audit-log?objectType=crm_opportunity&objectId=${OPPORTUNITY_ID}`]}>
        <Routes>
          <Route path="/audit-log" element={<AuditLogViewer />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['audit_logs'] }) },
    ),
    bundle,
  );
}

function actorCellOf(rowIndex: number): HTMLElement {
  // Row 0 is the header; the actor is the second column.
  const rows = screen.getAllByRole('row');
  return within(rows[rowIndex + 1]!).getAllByRole('cell')[1]!;
}

describe('audit-log viewer — the source that wrote (issue #2672)', () => {
  beforeEach(() => {
    get.mockClear();
  });

  it('shows the caller’s code under a system actor', async () => {
    await mount();
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(ROWS.length + 1));
    const cell = actorCellOf(0);
    expect(cell).toHaveTextContent('auditLog.actor.system');
    expect(cell).toHaveTextContent('Source: erp.sync');
  });

  it('shows the caller’s code under a named administrator', async () => {
    await mount();
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(ROWS.length + 1));
    const cell = actorCellOf(1);
    expect(cell).toHaveTextContent('Anna Admin (anna@example.com)');
    expect(cell).toHaveTextContent('Source: pim_connector');
  });

  it('shows the actor alone when the entry names no caller, or predates the field', async () => {
    await mount();
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(ROWS.length + 1));
    for (const index of [2, 3]) {
      expect(actorCellOf(index)).toHaveTextContent('auditLog.actor.system');
      expect(actorCellOf(index)).not.toHaveTextContent('Source:');
    }
  });

  it('labels the code neutrally, in English and Polish', () => {
    expect(auditLogsEn['auditLog.actor.source']).toBe('Source: {code}');
    expect(auditLogsPl['auditLog.actor.source']).toBe('Źródło: {code}');
    expect('auditLog.actor.integration' in auditLogsEn).toBe(false);
    expect('auditLog.actor.integration' in auditLogsPl).toBe(false);
  });
});
