import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { apiClient, useSaveParticipant, type SaveParticipantHandlers } from '@endora-commerce/admin-kit/lib';
import { EditorSection } from '@endora-commerce/admin-kit/ui';
import type { AdminZoneProps, OrganizationStatus } from '@endora-commerce/contracts';
import { adminSession, everyDeclaredModule, modulePresence, renderWithSession } from '../../helpers/render-with-session';
import { organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';

/**
 * Issue #2550 — `organization.detail.overview`, a stack on the organization detail's Overview tab,
 * mounted directly under the moderation panel.
 *
 * Its props are `organization.detail.after`'s (the id and the page's save session) plus the
 * organization's current `status`, so a contribution can render only while the organization is
 * `pending_verification`. The status follows the page: after a moderation decision the page
 * re-reads the organization and the zone renders again with the new status. Without a
 * contribution the tab is what it was — nothing is drawn between the moderation panel and the
 * registered address. A contribution that writes joins the page's one Save, and its unsaved
 * change marks the Overview tab, not Commerce.
 *
 * The contributor is a test-only module, `test_probe`, present only in this file.
 */

const getSpy = vi.fn();
const patchSpy = vi.fn();
const putSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: (...args: unknown[]) => putSpy(...args),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn(),
    },
  };
});

const { OrganizationDetail } = await import('../../../../packages/modules/organizations/src/admin/pages/OrganizationDetail');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const coreEn = read('../packages/modules/_i18n/i18n/en.json');
const orgEn = read('../packages/modules/organizations/i18n/en.json');
const T = (key: string): string => {
  const value = orgEn[key];
  if (value === undefined) throw new Error(`missing organizations key ${key}`);
  return value;
};
const C = (key: string): string => {
  const value = coreEn[key];
  if (value === undefined) throw new Error(`missing core key ${key}`);
  return value;
};

const ORG_ID = '00000000-0000-4000-8000-000000002550';
const ORG_URL = `/api/v1/admin/organizations/${ORG_ID}`;
const PROBE = 'test_probe';

type OverviewProps = AdminZoneProps<'organization.detail.overview'>;

/** Every set of props the probe panel rendered with, in order. */
const seen: OverviewProps[] = [];

/** A read-only panel that shows itself only while the organization waits for verification. */
function VerificationProbe(props: OverviewProps): ReactNode {
  seen.push(props);
  if (props.status !== 'pending_verification') return null;
  return (
    <EditorSection title="Verification probe">
      <p>{`probe status ${props.status}`}</p>
    </EditorSection>
  );
}

interface NoteDraft {
  readonly text: string;
}
/** One object: a new `loaded` value on every render re-bases the participant on every render. */
const NOTE_LOADED: NoteDraft = { text: '' };
const NOTE_HANDLERS: SaveParticipantHandlers<NoteDraft> = {
  changeCount: (draft, baseline) => (draft.text === baseline.text ? 0 : 1),
  validate: async () => ({ fields: {} }),
  save: async (draft) => {
    await apiClient.put('/probe-verification-note', draft);
    return draft;
  },
};

/** A panel that writes: it joins the page's one Save through the zone's session. */
function NoteProbe(props: OverviewProps): ReactNode {
  const part = useSaveParticipant(
    props.saveSession,
    { key: 'note', label: 'Verification note', writable: true, loaded: NOTE_LOADED },
    NOTE_HANDLERS,
  );
  return (
    <EditorSection title="Probe notes">
      <label>
        Verification note
        <input value={part.draft?.text ?? ''} onChange={(event): void => part.setDraft({ text: event.target.value })} />
      </label>
    </EditorSection>
  );
}

type Registry = readonly { moduleId: string; contributions: AdminContributions }[];
const registryOf = (load: () => Promise<{ default: (props: OverviewProps) => ReactNode }>): Registry => [
  {
    moduleId: PROBE,
    contributions: {
      zones: [zoneComponent('organization.detail.overview', load, { weight: 100, requiredPermission: 'test_probe:read' })],
    },
  },
];
const VERIFICATION_REGISTRY = registryOf(() => Promise.resolve({ default: VerificationProbe }));
const NOTE_REGISTRY = registryOf(() => Promise.resolve({ default: NoteProbe }));

let status: OrganizationStatus = 'pending_verification';

function company(): Record<string, unknown> {
  return {
    id: ORG_ID,
    name: 'Acme',
    legalName: null,
    taxId: 'PL1234567890',
    status,
    vatStatus: 'vat_payer',
    isPersonal: false,
    registeredAddress: { street: 'ul. Długa 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' },
    orderConfirmationEmails: [],
    fulfilmentStrategy: null,
    fulfilmentStrategyWarehouseOrder: null,
    customFieldValues: {},
    parentId: null,
    members: [],
    version: 1,
    updatedAt: '2026-05-01T09:00:00.000Z',
  };
}

function renderDetail(registry: Registry): void {
  renderWithSession(
    <MemoryRouter initialEntries={[`/organizations/${ORG_ID}`]}>
      <Routes>
        <Route path="/organizations/:id" element={<OrganizationDetail />} />
      </Routes>
    </MemoryRouter>,
    {
      session: adminSession({ permissions: ['*'] }),
      presence: modulePresence({ present: [...everyDeclaredModule(), PROBE] }),
      contributions: [...registry],
      bundle: { core: coreEn, organizations: orgEn },
    },
  );
}

const overviewTab = (): HTMLElement => document.querySelector<HTMLElement>('[data-org-tab="overview"]')!;

/** The Overview tab's direct child that holds `node`. */
function childOfOverview(node: Element): Element {
  const overview = overviewTab();
  let current: Element = node;
  while (current.parentElement !== overview) {
    if (current.parentElement === null) throw new Error('not inside the Overview tab');
    current = current.parentElement;
  }
  return current;
}

async function moderationSection(): Promise<Element> {
  return childOfOverview(await screen.findByText(C('organizations.moderation.title')));
}

beforeEach(() => {
  status = 'pending_verification';
  seen.length = 0;
  getSpy.mockReset().mockImplementation(async (url: string) => {
    if (url === ORG_URL) return { data: company() };
    if (url === `${ORG_URL}/restrictions`) {
      return { data: { organizationId: ORG_ID, paymentMethodIds: [], deliveryMethodIds: [], warehouseIds: [], version: 1 } };
    }
    if (url.startsWith('/api/v1/admin/warehouses')) return { items: [] };
    const channels = organizationSalesChannelsAnswer(url);
    if (channels) return channels;
    return { data: [], items: [], meta: { total: 0, page: 1, pageSize: 20 } };
  });
  patchSpy.mockReset();
  putSpy.mockReset().mockResolvedValue({ data: {} });
  postSpy.mockReset().mockImplementation(async (url: string) => {
    // The moderation decision: the next read of the organization answers the new status.
    if (url === `${ORG_URL}/approve`) status = 'active';
    return { data: {} };
  });
});
afterEach(() => cleanup());

describe('OrganizationDetail — the organization.detail.overview zone (issue #2550)', () => {
  it('renders a contribution on the Overview tab directly under the moderation panel', async () => {
    renderDetail(VERIFICATION_REGISTRY);
    const probe = await screen.findByText('probe status pending_verification');
    const moderation = await moderationSection();
    expect(childOfOverview(probe).previousElementSibling).toBe(moderation);
    // The registered address still follows the stack.
    const address = childOfOverview(screen.getByText(C('organizations.detail.registeredAddress')));
    expect(childOfOverview(probe).nextElementSibling).toBe(address);
  });

  it('hands the contribution the organization id, the page save session and the status', async () => {
    renderDetail(VERIFICATION_REGISTRY);
    await screen.findByText('probe status pending_verification');
    expect(seen.at(-1)).toEqual({
      organizationId: ORG_ID,
      saveSession: { sessionId: expect.any(String) },
      status: 'pending_verification',
    });
  });

  it('follows the page: after a moderation decision the zone renders with the new status', async () => {
    renderDetail(VERIFICATION_REGISTRY);
    await screen.findByText('probe status pending_verification');
    const moderation = await moderationSection();
    fireEvent.click(within(moderation as HTMLElement).getByRole('button', { name: C('organizations.moderation.action.approve') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(`${ORG_URL}/approve`, expect.anything()));
    await waitFor(() => expect(seen.at(-1)?.status).toBe('active'));
    expect(screen.queryByText(/probe status/)).toBeNull();
  });

  it('draws nothing between the moderation panel and the registered address without a contribution', async () => {
    renderDetail([]);
    const moderation = await moderationSection();
    const address = childOfOverview(await screen.findByText(C('organizations.detail.registeredAddress')));
    const between: Element[] = [];
    for (let node = moderation.nextElementSibling; node !== null && node !== address; node = node.nextElementSibling) {
      between.push(node);
    }
    // No frame, no heading, no rule: at most an empty mount point the stylesheet hides.
    for (const node of between) {
      expect(node.childElementCount).toBe(0);
      expect(node.textContent).toBe('');
      expect(node.className).toContain('empty:hidden');
      expect(node.className).not.toContain('border');
    }
  });

  it('past moderation, the contributions open the tab and the moderation section closes it', async () => {
    status = 'active';
    renderDetail(NOTE_REGISTRY);
    const note = await screen.findByLabelText('Verification note');
    const moderation = await moderationSection();
    const overview = overviewTab();
    expect(overview.firstElementChild).toBe(childOfOverview(note));
    expect(overview.lastElementChild).toBe(moderation);
    // The status can still be changed there: an active organization can be blocked.
    expect(within(moderation as HTMLElement).getByRole('button', { name: C('organizations.moderation.action.block') })).toBeEnabled();
  });

  it.each(['blocked', 'rejected'] as const)('a %s organization opens on its moderation, so its reason is not buried', async (current) => {
    status = current;
    renderDetail([]);
    const moderation = await moderationSection();
    expect(overviewTab().firstElementChild).toBe(moderation);
  });

  it('while awaiting verification, the moderation section opens the tab', async () => {
    renderDetail([]);
    const moderation = await moderationSection();
    expect(overviewTab().firstElementChild).toBe(moderation);
  });

  it('an Approve leaves the section where it was and says the organization was approved', async () => {
    renderDetail([]);
    const moderation = await moderationSection();
    fireEvent.click(within(moderation as HTMLElement).getByRole('button', { name: C('organizations.moderation.action.approve') }));
    await waitFor(() => expect(within(moderation as HTMLElement).getByText(C('organizations.moderation.success.approve'))).toBeInTheDocument());
    // Re-read as active: the same section, still first, still saying it.
    await within(moderation as HTMLElement).findByRole('button', { name: C('organizations.moderation.action.block') });
    expect(moderation.isConnected).toBe(true);
    expect(overviewTab().firstElementChild).toBe(moderation);
    expect(within(moderation as HTMLElement).getByText(C('organizations.moderation.success.approve'))).toBeInTheDocument();
  });

  it('a contribution that writes joins the one Save and marks Overview, not Commerce', async () => {
    renderDetail(NOTE_REGISTRY);
    fireEvent.change(await screen.findByLabelText('Verification note'), { target: { value: 'Called the company' } });
    const unsaved = T('detail.tabs.unsaved');
    await waitFor(() => expect(screen.getByRole('button', { name: /^Save 1 change$/ })).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: new RegExp(`^${T('detail.tabs.overview')}`) })).toHaveAccessibleName(
        new RegExp(unsaved.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      ),
    );
    expect(screen.getByRole('tab', { name: new RegExp(`^${T('detail.tabs.commerce')}`) })).toHaveAccessibleName(
      T('detail.tabs.commerce'),
    );

    fireEvent.click(screen.getByRole('button', { name: /^Save 1 change$/ }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledWith('/probe-verification-note', { text: 'Called the company' }));
    // The host had nothing to write.
    expect(patchSpy).not.toHaveBeenCalled();
  });
});
