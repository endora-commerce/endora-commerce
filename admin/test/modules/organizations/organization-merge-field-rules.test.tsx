import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { OrganizationMergePreview, OrganizationMergeView } from '@endora-commerce/contracts';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';

/**
 * `specs/193-admin-form-extensions/` D-300.28, T100 — a start the platform's
 * field-rule check refused, on the merge screen: each refused value is marked
 * on its choice row with the rule's message (or that the admin may not change
 * the field), with *Keep the survivor's value*; the e-mail union, never a
 * choice, is shown on a read-only combined row naming its remedy.
 */
const getSpy = vi.fn();
const postSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => getSpy(...a),
      post: (...a: unknown[]) => postSpy(...a),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { OrganizationMergeFlow } = await import('../../../../packages/modules/organizations/src/admin/merge/OrganizationMergeFlow');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const EN = read('../packages/modules/organizations/i18n/en.json');
const CORE = read('../packages/modules/_i18n/i18n/en.json');

const SURVIVOR = '00000000-0000-4000-8000-0000000000a1';
const LOSER = '00000000-0000-4000-8000-0000000000a2';
const MERGE = '00000000-0000-4000-8000-0000000000a3';

function merge(overrides: Partial<OrganizationMergeView> = {}): OrganizationMergeView {
  return {
    id: MERGE,
    hostType: 'organization',
    survivorId: SURVIVOR,
    loserId: LOSER,
    state: 'running',
    version: 3,
    source: null,
    actorKind: 'admin',
    actorAdminUserId: '00000000-0000-4000-8000-0000000000a4',
    startedAt: '2026-11-25T10:00:00.000Z',
    completedAt: null,
    cancelledAt: null,
    needsAttentionAt: null,
    lastErrorCode: null,
    fieldChoices: {},
    customFieldChoices: {},
    steps: [
      { moduleId: 'organizations', key: 'host-structure', phase: 'structure', state: 'done', movedCount: 2, deferredReason: null, lastErrorCode: null, trailing: false },
      { moduleId: 'orders', key: 'orders', phase: 'records', state: 'pending', movedCount: 0, deferredReason: null, lastErrorCode: null, trailing: false },
    ],
    survivorName: 'Acme S.A.',
    loserName: 'ACME (import)',
    actorName: 'Anna Nowak',
    ...overrides,
  };
}

function preview(overrides: Partial<OrganizationMergePreview> = {}): OrganizationMergePreview {
  return {
    refusals: [],
    fields: [
      { code: 'legalName', survivor: 'Acme Spółka Akcyjna', loser: 'ACME S.A.', default: 'survivor' },
      { code: 'taxId', survivor: null, loser: '5260250995', default: 'loser' },
    ],
    customFields: [],
    participants: [
      { moduleId: 'orders', key: 'orders', phase: 'records', counts: { 'Order.organizationId': 12 }, conflicts: [], warnings: [{ code: 'credit_over_limit' }] },
      {
        moduleId: 'api_keys',
        key: 'api-keys',
        phase: 'configuration',
        counts: { 'ApiKey.organizationId': 2 },
        conflicts: [],
        warnings: [{ code: 'API_KEY_BOUND_KEYS_REPOINTED', details: { count: 2, ids: ['k1', 'k2'] } }],
      },
    ],
    incomplete: [],
    ...overrides,
  };
}

function render(ui: React.ReactElement, path: string, routePath: string, permissions: string[] = ['*']): ReturnType<typeof renderWithI18n> {
  return renderWithI18n(
    withSession(
      <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={routePath} element={ui} />
            <Route path="/organizations/merges/:mergeId" element={<p>progress page</p>} />
            <Route path="/organizations/:id" element={<p>organization page</p>} />
          </Routes>
        </MemoryRouter>
      </AppLanguageContext.Provider>,
      { session: adminSession({ permissions }), presence: modulePresence({ present: ['organizations'] }), contributions: [] },
    ),
    { core: CORE, organizations: EN, orders: { 'module.name': 'Orders' }, acme: { 'adminRoles.permission.acme:recipients': 'Change order recipients' } },
  );
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  getSpy.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/v1/admin/organizations?')) {
      const data = [{ id: LOSER, name: 'ACME (import)', legalName: null, status: 'active' }];
      return { data, meta: { page: 1, pageSize: 20, total: 1 }, pagination: { cursor: null, hasMore: false, limit: 25 } };
    }
    return { data: [] };
  });
});

function renderFlow(onStarted = vi.fn()): ReturnType<typeof renderWithI18n> {
  return render(
    <OrganizationMergeFlow survivorId={SURVIVOR} survivorName="Acme S.A." onCancel={vi.fn()} onStarted={onStarted} />,
    '/flow',
    '/flow',
  );
}

async function pickDuplicate(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('combobox', { name: EN['merge.flow.picker']! }));
  await user.click(await screen.findByRole('option', { name: /ACME \(import\)/ }));
  fireEvent.click(screen.getByRole('button', { name: EN['merge.flow.next']! }));
}


const { ApiError } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');

const refused = (code: 'FIELD_RULE_VIOLATION' | 'FIELD_WRITE_FORBIDDEN', details: unknown[]) =>
  new ApiError(code === 'FIELD_RULE_VIOLATION' ? 422 : 403, { error: { code, message: 'Refused.', requestId: 'r', details } } as never);

async function toConfirmAndStart(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: EN['merge.flow.next']! }));
  await user.click(screen.getByRole('checkbox', { name: EN['merge.flow.acknowledge']! }));
  await user.click(screen.getByRole('button', { name: EN['merge.flow.start']! }));
}

const NAME_PREVIEW = preview({
  fields: [{ code: 'name', survivor: 'Acme', loser: 'Acme Spolka z ograniczona odpowiedzialnoscia', default: 'survivor' }],
});

describe('a start the field rules refused (193 D-300.28)', () => {
  it('marks the refused value on its row, offers the survivor’s value, and starts again with it', async () => {
    postSpy.mockResolvedValueOnce({ data: NAME_PREVIEW });
    postSpy.mockRejectedValueOnce(refused('FIELD_RULE_VIOLATION', [{ path: 'name', code: 'too_long', message: 'At most 20 characters.' }]));
    postSpy.mockResolvedValueOnce({ data: merge() });
    const user = userEvent.setup();
    const { container } = renderFlow();
    await pickDuplicate(user);
    const row = await screen.findByRole('radiogroup', { name: EN['merge.field.name']! });
    await user.click(within(row).getByRole('radio', { name: /odpowiedzialnoscia/ }));
    await toConfirmAndStart(user);

    // Back on the review step, the refusal said beside the value it refuses —
    // and focus moved to its summary, since the Start button it was on is gone
    // (WCAG 2.2 SC 2.4.3). The summary is no live region: focus reads it once.
    const summary = (await screen.findByText(EN['merge.flow.fieldRefused.title']!)).closest('[tabindex="-1"]');
    expect(summary).not.toBeNull();
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).not.toHaveAttribute('role', 'alert');
    expect(summary).not.toHaveAttribute('role', 'status');
    const chosen = within(screen.getByRole('radiogroup', { name: EN['merge.field.name']! })).getByRole('radio', { name: /odpowiedzialnoscia/ });
    expect(chosen).toHaveAttribute('aria-invalid', 'true');
    expect(chosen).toHaveAccessibleDescription('At most 20 characters.');
    await expectNoAxeViolations(container);

    await user.click(screen.getByRole('button', { name: EN['merge.flow.fieldRefused.keepSurvivor']! }));
    const kept = within(screen.getByRole('radiogroup', { name: EN['merge.field.name']! })).getByRole('radio', { name: /^.*Acme$/ });
    expect(kept).toBeChecked();
    // The button removed itself; focus is on the value it chose, not on <body>.
    expect(kept).toHaveFocus();
    expect(screen.queryByText('At most 20 characters.')).toBeNull();
    await toConfirmAndStart(user);
    await waitFor(() =>
      expect(postSpy).toHaveBeenLastCalledWith(`/api/v1/admin/organizations/${SURVIVOR}/merges`, expect.objectContaining({ fieldChoices: { name: 'survivor' } })),
    );
  });

  it('says the admin may not change a field the start forbids', async () => {
    postSpy.mockResolvedValueOnce({ data: preview({ fields: [{ code: 'vatStatus', survivor: 'vat_payer', loser: 'vat_exempt', default: 'survivor' }] }) });
    postSpy.mockRejectedValueOnce(
      refused('FIELD_WRITE_FORBIDDEN', [{ path: 'vatStatus', permission: 'organizations:change-tax-id', reason: 'missing-permission', message: 'Forbidden.' }]),
    );
    const user = userEvent.setup();
    renderFlow();
    await pickDuplicate(user);
    const row = await screen.findByRole('radiogroup', { name: EN['merge.field.vatStatus']! });
    await user.click(within(row).getAllByRole('radio')[1]!);
    await toConfirmAndStart(user);
    expect(await screen.findByText(EN['merge.flow.fieldRefused.forbidden']!)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: EN['merge.flow.fieldRefused.keepSurvivor']! })).toBeInTheDocument();
  });

  it('shows a refused e-mail union on a read-only combined row, with the remedy that fits', async () => {
    postSpy.mockResolvedValueOnce({ data: preview() });
    postSpy.mockRejectedValueOnce(
      refused('FIELD_WRITE_FORBIDDEN', [{ path: 'orderConfirmationEmails', permission: 'acme:recipients', reason: 'missing-permission', message: 'Forbidden.' }]),
    );
    const user = userEvent.setup();
    renderFlow();
    await pickDuplicate(user);
    await screen.findByRole('radiogroup', { name: EN['merge.field.legalName']! });
    await toConfirmAndStart(user);
    const union = await screen.findByRole('group', { name: EN['merge.flow.union.label']! });
    expect(within(union).queryByRole('radio')).toBeNull();
    // The permission by its label, as the roles screen shows it.
    expect(within(union).getByText(EN['merge.flow.union.needsPermission']!.replace('{permission}', 'Change order recipients'))).toBeInTheDocument();
    // Nothing on this screen fixes it, and Next still leads on: the screen says so beside it.
    expect(screen.getByText(EN['merge.flow.union.notHere']!)).toBeInTheDocument();
  });

  it('says the envelope’s message where the start failed when no refused field has a row here', async () => {
    postSpy.mockResolvedValueOnce({ data: preview() });
    postSpy.mockRejectedValueOnce(
      refused('FIELD_RULE_VIOLATION', [{ path: 'extensions.acme.tier', code: 'required', message: 'Tier is required.' }]),
    );
    const user = userEvent.setup();
    renderFlow();
    await pickDuplicate(user);
    await screen.findByRole('radiogroup', { name: EN['merge.field.legalName']! });
    await toConfirmAndStart(user);
    expect(await screen.findByText('Refused.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: EN['merge.flow.start']! })).toBeInTheDocument();
    expect(screen.queryByText(EN['merge.flow.fieldRefused.title']!)).toBeNull();
  });

  it('names the recipient fix for a union a rule refuses', async () => {
    postSpy.mockResolvedValueOnce({ data: preview() });
    postSpy.mockRejectedValueOnce(
      refused('FIELD_RULE_VIOLATION', [{ path: 'orderConfirmationEmails', code: 'pattern', message: 'Use the company domain.' }]),
    );
    const user = userEvent.setup();
    renderFlow();
    await pickDuplicate(user);
    await screen.findByRole('radiogroup', { name: EN['merge.field.legalName']! });
    await toConfirmAndStart(user);
    const union = await screen.findByRole('group', { name: EN['merge.flow.union.label']! });
    expect(within(union).getByText('Use the company domain.')).toBeInTheDocument();
    expect(within(union).getByText(EN['merge.flow.union.fixRecipients']!)).toBeInTheDocument();
  });
});

describe('a field the admin may not change, locked up front (193 T107, #2094)', () => {
  const LOCKED_PREVIEW = preview({
    fields: [
      { code: 'vatStatus', survivor: 'vat_payer', loser: 'reverse_charge', default: 'loser', writable: false },
      { code: 'legalName', survivor: 'Acme Spółka Akcyjna', loser: 'ACME S.A.', default: 'survivor', writable: true },
    ],
  });

  it('keeps the survivor’s value on the row, says why, and starts with it', async () => {
    postSpy.mockResolvedValueOnce({ data: LOCKED_PREVIEW });
    postSpy.mockResolvedValueOnce({ data: merge() });
    const onStarted = vi.fn();
    const user = userEvent.setup();
    const { container } = renderFlow(onStarted);
    await pickDuplicate(user);

    const row = await screen.findByRole('radiogroup', { name: EN['merge.field.vatStatus']! });
    const [kept, taken] = within(row).getAllByRole('radio');
    // The preview's default would have taken the duplicate's value; the lock overrides it.
    expect(kept).toBeChecked();
    expect(taken).toBeDisabled();
    expect(taken).not.toBeChecked();
    expect(row).toHaveAccessibleDescription(EN['merge.flow.fieldRefused.forbidden']!);
    expect(within(row.parentElement!).getByText(EN['merge.flow.fieldRefused.forbidden']!)).toBeInTheDocument();
    // A row the admin may change is left as it was.
    const free = screen.getByRole('radiogroup', { name: EN['merge.field.legalName']! });
    for (const radio of within(free).getAllByRole('radio')) expect(radio).toBeEnabled();
    await expectNoAxeViolations(container);

    await user.click(taken!);
    expect(kept).toBeChecked();

    await toConfirmAndStart(user);
    await waitFor(() => expect(onStarted).toHaveBeenCalled());
    expect(postSpy).toHaveBeenLastCalledWith(
      `/api/v1/admin/organizations/${SURVIVOR}/merges`,
      expect.objectContaining({ fieldChoices: { vatStatus: 'survivor', legalName: 'survivor' } }),
    );
    // Nothing the screen could have prevented was refused.
    expect(screen.queryByText(EN['merge.flow.fieldRefused.title']!)).toBeNull();
  });

  it('another duplicate reviewed after a refusal inherits none of its marks', async () => {
    const OTHER = '00000000-0000-4000-8000-0000000000a9';
    const listed = getSpy.getMockImplementation()!;
    getSpy.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/v1/admin/organizations?')) {
        const data = [
          { id: LOSER, name: 'ACME (import)', legalName: null, status: 'active' },
          { id: OTHER, name: 'Acme Two', legalName: null, status: 'active' },
        ];
        return { data, meta: { page: 1, pageSize: 20, total: 2 }, pagination: { cursor: null, hasMore: false, limit: 25 } };
      }
      return listed(url);
    });
    postSpy.mockResolvedValueOnce({ data: NAME_PREVIEW });
    postSpy.mockRejectedValueOnce(refused('FIELD_RULE_VIOLATION', [{ path: 'name', code: 'too_long', message: 'At most 20 characters.' }]));
    postSpy.mockResolvedValueOnce({ data: NAME_PREVIEW });
    const user = userEvent.setup();
    renderFlow();
    await pickDuplicate(user);
    const row = await screen.findByRole('radiogroup', { name: EN['merge.field.name']! });
    await user.click(within(row).getByRole('radio', { name: /odpowiedzialnoscia/ }));
    await toConfirmAndStart(user);
    expect(await screen.findByText(EN['merge.flow.fieldRefused.title']!)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: CORE['common.action.back']! }));
    await user.click(screen.getByRole('combobox', { name: EN['merge.flow.picker']! }));
    await user.click(await screen.findByRole('option', { name: /Acme Two/ }));
    fireEvent.click(screen.getByRole('button', { name: EN['merge.flow.next']! }));
    const again = await screen.findByRole('radiogroup', { name: EN['merge.field.name']! });
    expect(screen.queryByText(EN['merge.flow.fieldRefused.title']!)).toBeNull();
    expect(within(again.parentElement!).queryByText('At most 20 characters.')).toBeNull();
    for (const radio of within(again).getAllByRole('radio')) expect(radio).toBeEnabled();
  });

  it('leaves a row unlocked when the preview did not judge it', async () => {
    postSpy.mockResolvedValueOnce({ data: preview({ fields: [{ code: 'vatStatus', survivor: 'vat_payer', loser: 'reverse_charge', default: 'survivor' }] }) });
    const user = userEvent.setup();
    renderFlow();
    await pickDuplicate(user);
    const row = await screen.findByRole('radiogroup', { name: EN['merge.field.vatStatus']! });
    for (const radio of within(row).getAllByRole('radio')) expect(radio).toBeEnabled();
    expect(screen.queryByText(EN['merge.flow.fieldRefused.forbidden']!)).toBeNull();
  });
});

describe('combined e-mails the admin may not change, said up front (#2169)', () => {
  it('shows the read-only combined row before the start, naming the permission, and leaves Next and Merge enabled', async () => {
    postSpy.mockResolvedValueOnce({ data: preview({ orderConfirmationEmails: { writable: false, permission: 'acme:recipients' } }) });
    postSpy.mockRejectedValueOnce(
      refused('FIELD_WRITE_FORBIDDEN', [{ path: 'orderConfirmationEmails', permission: 'acme:recipients', reason: 'missing-permission', message: 'Forbidden.' }]),
    );
    const user = userEvent.setup();
    const { container } = renderFlow();
    await pickDuplicate(user);

    const union = await screen.findByRole('group', { name: EN['merge.flow.union.label']! });
    expect(within(union).queryByRole('radio')).toBeNull();
    expect(within(union).getByText(EN['merge.flow.union.needsPermission']!.replace('{permission}', 'Change order recipients'))).toBeInTheDocument();
    // Not a refusal yet: nothing was started, so no refusal summary.
    expect(screen.queryByText(EN['merge.flow.fieldRefused.title']!)).toBeNull();
    // Before a start, the remedy is the permission holder, not fixing the e-mails (#2173 review).
    expect(screen.queryByText(EN['merge.flow.union.notHere']!)).toBeNull();
    await expectNoAxeViolations(container);

    // The start stays the control: Next and Merge are enabled, and its 403 lands on the same row.
    const next = screen.getByRole('button', { name: EN['merge.flow.next']! });
    expect(next).toBeEnabled();
    fireEvent.click(next);
    await user.click(screen.getByRole('checkbox', { name: EN['merge.flow.acknowledge']! }));
    const start = screen.getByRole('button', { name: EN['merge.flow.start']! });
    expect(start).toBeEnabled();
    await user.click(start);
    expect(await screen.findByText(EN['merge.flow.fieldRefused.title']!)).toBeInTheDocument();
    const refusedRow = screen.getByRole('group', { name: EN['merge.flow.union.label']! });
    expect(within(refusedRow).getByText(EN['merge.flow.fieldRefused.forbidden']!)).toBeInTheDocument();
    expect(screen.getAllByRole('group', { name: EN['merge.flow.union.label']! })).toHaveLength(1);
  });

  it('shows no combined row when the preview judged them writable or did not judge them', async () => {
    for (const orderConfirmationEmails of [{ writable: true }, undefined]) {
      postSpy.mockResolvedValueOnce({ data: preview(orderConfirmationEmails === undefined ? {} : { orderConfirmationEmails }) });
      const user = userEvent.setup();
      const { unmount } = renderFlow();
      await pickDuplicate(user);
      await screen.findByRole('radiogroup', { name: EN['merge.field.legalName']! });
      expect(screen.queryByRole('group', { name: EN['merge.flow.union.label']! })).toBeNull();
      expect(screen.queryByText(EN['merge.flow.union.notHere']!)).toBeNull();
      unmount();
    }
  });
});
