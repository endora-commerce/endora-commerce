import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ModerationEvaluationRecord, OrganizationModerationSummary } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * `specs/188-policy-points/` T051 (FR-040, FR-044) — the moderation queue and
 * the Organization's automatic evaluation, as the admin renders them:
 *
 *  - the list reads `?status=` as its first filter, so the queue deep-links;
 *  - filtered to pending, a *Waiting because* column shows the first reason
 *    and "+n", every reason behind a disclosure;
 *  - the panel shows the latest evaluation (verdict, reasons, failed and
 *    skipped rules, trigger and time), the earlier ones behind a disclosure,
 *    and "No automatic evaluation" when there is none;
 *  - every enum value through `defineEnumLabels`.
 */

const getSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: (...a: unknown[]) => getSpy(...a), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
const { OrganizationsList } = await import('../../../../packages/modules/organizations/src/admin/pages/OrganizationsList');
const { OrganizationModerationQueuePage } = await import(
  '../../../../packages/modules/organizations/src/admin/pages/OrganizationModerationQueuePage'
);
const { ModerationActionsPanel } = await import('../../../../packages/modules/organizations/src/admin/panels/ModerationActionsPanel');
const { moderationTriggerLabels, moderationVerdictLabels, policyFailureKindLabels } = await import(
  '../../../../packages/modules/organizations/src/admin/lib/labels'
);

const en = { ...shippedCoreBundle('en'), ...shippedModuleBundle('organizations', 'en') };
const organizationsEn = en.organizations!;
const t = (key: string): string => organizationsEn[key] ?? key;

const LIST_PATH = '/api/v1/admin/organizations';
const ORG_A = '00000000-0000-4000-8000-000000188a01';
const ORG_B = '00000000-0000-4000-8000-000000188a02';

const reason = (code: string, label: string, moduleId = 'acme_rules') => ({ code, label, moduleId, participantId: 'rule' });
const SUMMARY: OrganizationModerationSummary = {
  verdict: 'hold',
  evaluatedAt: '2026-11-30T10:00:00.000Z',
  reasons: [
    reason('domain_listed', 'The e-mail domain is on the review list'),
    reason('registry_not_validated', 'The company registry did not confirm the tax ID'),
    reason('mode_manual', 'Moderation mode is manual', 'organizations'),
  ],
};

const pendingRow = (id: string, name: string, moderation: OrganizationModerationSummary | null) => ({
  id,
  name,
  taxId: 'PL0000000001',
  isPersonal: false,
  status: 'pending_verification',
  vatStatus: 'vat_payer',
  createdAt: '2026-11-30T09:00:00.000Z',
  moderation,
});

beforeEach(() => {
  setMobileViewport(false);
  getSpy.mockReset();
});
afterEach(() => cleanup());

describe('OrganizationsList — the moderation queue (188 T051)', () => {
  beforeEach(() => {
    getSpy.mockImplementation((path: string) => {
      if (path.startsWith(`${LIST_PATH}?`)) {
        return Promise.resolve({
          data: [pendingRow(ORG_A, 'Firma A', SUMMARY), pendingRow(ORG_B, 'Firma B', null)],
          meta: { page: 1, pageSize: 20, total: 2 },
          pagination: { cursor: null, hasMore: false, limit: 20 },
        });
      }
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });
  });

  async function renderList(entry: string): Promise<void> {
    renderWithI18n(
      withSession(
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/organizations" element={<OrganizationsList />} />
          </Routes>
        </MemoryRouter>,
        { session: adminSession({ permissions: ['customers:read'] }), presence: modulePresence({ present: ['organizations'] }), contributions: [] },
      ),
      en,
      { language: 'en' },
    );
    await screen.findByRole('link', { name: 'Firma A' });
  }

  it('reads ?status= as its first filter, so the queue deep-links', async () => {
    await renderList('/organizations?status=pending_verification');
    const first = new URLSearchParams((getSpy.mock.calls[0]![0] as string).split('?')[1]);
    expect(first.get('filter[status]')).toBe('pending_verification');
    expect(screen.getByRole('combobox', { name: /status/i })).toHaveValue('pending_verification');
  });

  it('shows Waiting because: the first reason, "+n", and every reason behind a disclosure', async () => {
    await renderList('/organizations?status=pending_verification');
    expect(screen.getAllByText(t('moderation.policy.column.waitingBecause')).length).toBeGreaterThan(0);
    const row = screen.getByRole('link', { name: 'Firma A' }).closest('tr')!;
    expect(within(row).getByText('The e-mail domain is on the review list')).toBeInTheDocument();
    expect(within(row).getByText('+2')).toBeInTheDocument();
    await userEvent.click(within(row).getByRole('button', { expanded: false }));
    expect(within(row).getByText('Moderation mode is manual')).toBeInTheDocument();
    expect(within(row).getByText('The company registry did not confirm the tax ID')).toBeInTheDocument();
    const other = screen.getByRole('link', { name: 'Firma B' }).closest('tr')!;
    expect(within(other).getByText(t('moderation.policy.noEvaluation'))).toBeInTheDocument();
  });

  it('names each row\'s disclosure after its Organization, so the buttons are told apart', async () => {
    getSpy.mockImplementation((path: string) =>
      path.startsWith(`${LIST_PATH}?`)
        ? Promise.resolve({
            data: [pendingRow(ORG_A, 'Firma A', SUMMARY), pendingRow(ORG_B, 'Firma B', SUMMARY)],
            meta: { page: 1, pageSize: 20, total: 2 },
            pagination: { cursor: null, hasMore: false, limit: 20 },
          })
        : Promise.reject(new Error(`unexpected GET ${path}`)),
    );
    await renderList('/organizations?status=pending_verification');
    const rowA = screen.getByRole('link', { name: 'Firma A' }).closest('tr')!;
    const rowB = screen.getByRole('link', { name: 'Firma B' }).closest('tr')!;
    const buttonA = within(rowA).getByRole('button', { expanded: false });
    const buttonB = within(rowB).getByRole('button', { expanded: false });
    expect(buttonA).toHaveAccessibleName(expect.stringContaining('Firma A'));
    expect(buttonB).toHaveAccessibleName(expect.stringContaining('Firma B'));
    expect(buttonA).not.toHaveAccessibleName(expect.stringContaining('Firma B'));
  });

  it('the moderation queue route opens the list filtered to pending (the palette action\'s target)', async () => {
    renderWithI18n(
      withSession(
        <MemoryRouter initialEntries={['/organizations/moderation']}>
          <Routes>
            <Route path="/organizations/moderation" element={<OrganizationModerationQueuePage />} />
          </Routes>
        </MemoryRouter>,
        { session: adminSession({ permissions: ['customers:read'] }), presence: modulePresence({ present: ['organizations'] }), contributions: [] },
      ),
      en,
      { language: 'en' },
    );
    await screen.findByRole('link', { name: 'Firma A' });
    expect(screen.getByRole('heading', { level: 1, name: t('moderation.queue.title') })).toBeInTheDocument();
    expect(new URLSearchParams((getSpy.mock.calls[0]![0] as string).split('?')[1]).get('filter[status]')).toBe('pending_verification');
    expect(screen.getAllByText(t('moderation.policy.column.waitingBecause')).length).toBeGreaterThan(0);
  });

  it('shows no Waiting because column for any other filter', async () => {
    await renderList('/organizations');
    expect(screen.queryByText(t('moderation.policy.column.waitingBecause'))).toBeNull();
  });
});

describe('ModerationActionsPanel — the automatic evaluation (188 T051)', () => {
  const record = (overrides: Partial<ModerationEvaluationRecord>): ModerationEvaluationRecord => ({
    id: '00000000-0000-4000-8000-000000188b01',
    trigger: 'registry_lookup_resolved',
    verdict: 'hold',
    createdAt: '2026-11-30T10:00:00.000Z',
    reasons: [reason('participant_failed', 'A moderation rule failed')],
    failed: [{ moduleId: 'acme_rules', participantId: 'erp', kind: 'timeout' }],
    skipped: [{ moduleId: 'acme_off', participantId: 'domains' }],
    inputDigest: { country: 'PL', registryLookupOutcome: 'validated', registryProvider: 'mf_pl', isPersonal: false },
    ...overrides,
  });

  function renderPanel(status: 'pending_verification' | 'active', items: ModerationEvaluationRecord[] | Error): void {
    getSpy.mockImplementation((path: string) =>
      path === `${LIST_PATH}/${ORG_A}/moderation-evaluations`
        ? items instanceof Error
          ? Promise.reject(items)
          : Promise.resolve({ items })
        : Promise.reject(new Error(`unexpected GET ${path}`)),
    );
    renderWithI18n(
      <ModerationActionsPanel organizationId={ORG_A} status={status} version={1} canModerate={false} onChanged={() => undefined} />,
      en,
      { language: 'en' },
    );
  }

  it('shows the latest verdict, reasons, failed and skipped rules, trigger and time, and the history', async () => {
    renderPanel('pending_verification', [
      record({}),
      record({ id: '00000000-0000-4000-8000-000000188b02', trigger: 'registered', reasons: [reason('mode_manual', 'Moderation mode is manual', 'organizations')], failed: [], skipped: [] }),
    ]);
    const section = await screen.findByRole('region', { name: t('moderation.policy.heading') });
    expect(within(section).getByText(new RegExp(`${t('moderation.policy.verdict.hold')}.*${t('moderation.policy.trigger.registry_lookup_resolved')}`))).toBeInTheDocument();
    expect(within(section).getByText('A moderation rule failed')).toBeInTheDocument();
    expect(within(section).getByText(new RegExp(`acme_rules · erp.*${t('moderation.policy.failure.timeout')}`))).toBeInTheDocument();
    expect(within(section).getByText('acme_off · domains')).toBeInTheDocument();
    const history = within(section).getByText(t('moderation.policy.history').replace('{count}', '1'));
    await userEvent.click(history);
    expect(within(section).getByText('Moderation mode is manual')).toBeInTheDocument();
  });

  it('says "No automatic evaluation" when none was recorded', async () => {
    renderPanel('pending_verification', []);
    expect(await screen.findByText(t('moderation.policy.noEvaluation'))).toBeInTheDocument();
  });

  it('says so when the evaluation cannot be loaded, with a way to retry', async () => {
    renderPanel('pending_verification', new Error('offline'));
    expect(await screen.findByText(t('moderation.policy.loadFailed'))).toBeInTheDocument();
    // Announced: the status region empties on error, so the failure carries its own alert (WCAG 4.1.3).
    expect(screen.getByRole('alert')).toHaveTextContent(t('moderation.policy.loadFailed'));
    expect(screen.getByRole('button', { name: t('moderation.policy.retry') })).toBeInTheDocument();
  });

  it('asks nothing for an organization that is not pending', async () => {
    renderPanel('active', []);
    expect(screen.queryByText(t('moderation.policy.heading'))).toBeNull();
    expect(getSpy).not.toHaveBeenCalled();
  });
});

describe('moderation enum labels (188 T051)', () => {
  it('labels every value through the bundle, and an unknown value as itself', () => {
    for (const value of moderationTriggerLabels.values) expect(t(`moderation.policy.trigger.${value}`)).not.toMatch(/^moderation\./);
    expect(moderationVerdictLabels.label(t, 'hold')).toBe(t('moderation.policy.verdict.hold'));
    expect(policyFailureKindLabels.label(t, 'write-attempt')).toBe(t('moderation.policy.failure.write_attempt'));
    expect(policyFailureKindLabels.label(t, 'something-new')).toBe('something-new');
    for (const value of policyFailureKindLabels.values) expect(policyFailureKindLabels.label(t, value)).not.toMatch(/^moderation\./);
  });
});
