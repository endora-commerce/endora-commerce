import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { INERT_SAVE_SESSION } from '@endora-commerce/admin-kit/lib';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * `sales_channels` contributes the category editor's channel membership (issue #2680).
 *
 * A channel with no category assignment shows every category; a channel with at least one shows
 * a category only when the category and every ancestor are assigned there. The panel says so in
 * its description, warns under an assigned channel whose parents are not all assigned there, and
 * asks before a category becomes a channel's first assignment — the one write that makes every
 * other category disappear from that channel's storefront.
 *
 * The notes come from `GET /api/v1/admin/catalog/categories/:id/channel-visibility`, gated on
 * `catalog:read`. Without that code, or when the read fails, the list renders as it does for a
 * product: no notes and no question.
 */

const getSpy = vi.fn();
const putSpy = vi.fn();
const deleteSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: (...args: unknown[]) => putSpy(...args),
      patch: vi.fn(),
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

const salesChannels = await import('@endora-commerce/mod-sales-channels/admin');

const CATEGORY_ID = '33333333-3333-4333-8333-333333333301';
const RETAIL = '44444444-4444-4444-8444-444444444401';
const B2B = '44444444-4444-4444-8444-444444444402';
const EXPORT = '44444444-4444-4444-8444-444444444403';
const VISIBILITY_URL = `/api/v1/admin/catalog/categories/${CATEGORY_ID}/channel-visibility`;

const ancestor = (n: number): { id: string; name: Record<string, string> } => ({
  id: `55555555-5555-4555-8555-55555555550${n}`,
  name: { 'en-US': `Parent ${n}`, 'pl-PL': `Rodzic ${n}` },
});

const REGISTRY = [{ moduleId: 'sales_channels', contributions: salesChannels.contributions }];

const BUNDLE: Bundle = {
  sales_channels: {
    'membership.title': 'membership.title',
    'membership.loading': 'membership.loading',
    'membership.empty': 'membership.empty',
    'membership.action.add': 'membership.action.add',
    'membership.action.remove': 'membership.action.remove',
    'membership.action.pickChannel': 'membership.action.pickChannel',
    'membership.defaultSuffix': '',
    'membership.announce.added': 'added to {code}',
    'membership.announce.removed': 'removed from {code}',
    'badge.systemDefault': 'badge.systemDefault',
    'status.inactive': 'status.inactive',
    'categoryChannels.description': 'categoryChannels.description',
    'categoryChannels.hiddenByParents': 'hidden on {channel}:',
    'categoryChannels.moreParents.one': 'and {count} more',
    'categoryChannels.moreParents.other': 'and {count} more',
    'categoryChannels.firstAssignment.title': 'first on {channel}',
    'categoryChannels.firstAssignment.body': 'restricts {channel}',
    'categoryChannels.firstAssignment.confirm': 'categoryChannels.firstAssignment.confirm',
  },
};

const ALL_WRITE = ['sales_channels:read', 'sales_channels:write', 'catalog:read', 'catalog:write'];

interface Entry {
  channelId: string;
  code: string;
  assigned: boolean;
  channelHasCategoryAssignments: boolean;
  unassignedAncestors: { id: string; name: Record<string, string> }[];
}

let membership: { id: string; code: string }[];
let visibility: Entry[] | Error;

function channel(id: string, code: string): Record<string, unknown> {
  return { id, code, name: { 'en-US': code }, active: true, systemDefault: code === 'retail' };
}

function renderZone(permissions: readonly string[] = ALL_WRITE): HTMLElement {
  const { container } = renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/catalog/categories']}>
        <AdminZone name="category.editor.after" props={{ categoryId: CATEGORY_ID, saveSession: INERT_SAVE_SESSION }} />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: [...permissions] }),
        presence: modulePresence({ present: ['sales_channels'] }),
        contributions: REGISTRY,
      },
    ),
    BUNDLE,
  );
  return container;
}

function rowOf(code: string): HTMLElement {
  const row = [...document.querySelectorAll('li')].find((li) => li.textContent?.includes(code));
  expect(row, code).toBeDefined();
  return row as HTMLElement;
}

async function pickAndAdd(code: string): Promise<void> {
  const select = await waitFor(() => {
    const found = document.querySelector('select');
    expect(found).not.toBeNull();
    expect([...found!.querySelectorAll('option')].map((o) => o.value)).toContain(code);
    return found as HTMLSelectElement;
  });
  fireEvent.change(select, { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'membership.action.add' }));
}

describe('sales_channels contributes the category editor channels zone (issue #2680)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    membership = [{ id: RETAIL, code: 'retail' }];
    visibility = [
      { channelId: RETAIL, code: 'retail', assigned: true, channelHasCategoryAssignments: true, unassignedAncestors: [] },
      { channelId: B2B, code: 'b2b', assigned: false, channelHasCategoryAssignments: true, unassignedAncestors: [] },
      { channelId: EXPORT, code: 'export', assigned: false, channelHasCategoryAssignments: false, unassignedAncestors: [] },
    ];
    getSpy.mockImplementation(async (url: string) => {
      if (url === VISIBILITY_URL) {
        if (visibility instanceof Error) throw visibility;
        return { data: { categoryId: CATEGORY_ID, channels: visibility } };
      }
      if (url.includes('/by-entity/category/')) {
        return {
          entityType: 'category',
          entityId: CATEGORY_ID,
          channels: membership.map((m) => channel(m.id, m.code)),
        };
      }
      if (url.startsWith('/api/v1/admin/sales-channels')) {
        const all = [channel(RETAIL, 'retail'), channel(B2B, 'b2b'), channel(EXPORT, 'export')];
        return { items: all, page: 1, pageSize: 20, total: all.length };
      }
      throw new Error(`unexpected url ${url}`);
    });
    putSpy.mockImplementation(async (url: string) => {
      const code = decodeURIComponent(url.split('/')[5]!);
      const id = code === 'b2b' ? B2B : code === 'export' ? EXPORT : RETAIL;
      membership = [...membership, { id, code }];
      return {};
    });
    deleteSpy.mockImplementation(async (url: string) => {
      const code = decodeURIComponent(url.split('/')[5]!);
      membership = membership.filter((m) => m.code !== code);
      return {};
    });
  });

  it('declares the member at weight 200 behind the read code, after price_lists', () => {
    const zone = (salesChannels.contributions.zones ?? []).find(
      (candidate) => candidate.zone === 'category.editor.after',
    );
    expect(zone).toBeDefined();
    expect(zone!.match).toBeUndefined();
    expect(zone!.weight).toBe(200);
    expect(zone!.requiredPermission).toBe('sales_channels:read');
    expect(typeof zone!.component).toBe('function');
  });

  it('renders the category membership with the rule as its description', async () => {
    const container = renderZone();
    await waitFor(() => expect(container.textContent).toContain('retail'));
    expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/sales-channels/by-entity/category/${CATEGORY_ID}`);
    const section = container.querySelector('section[data-slot="editor-section"]')!;
    expect(section.textContent).toContain('categoryChannels.description');
  });

  it('names every unassigned parent, root first, each a link to its category', async () => {
    visibility = [
      {
        channelId: RETAIL,
        code: 'retail',
        assigned: true,
        channelHasCategoryAssignments: true,
        unassignedAncestors: [ancestor(1), ancestor(2)],
      },
    ];
    renderZone();
    await waitFor(() => expect(rowOf('retail').textContent).toContain('hidden on retail:'));
    const links = within(rowOf('retail')).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Parent 1', 'Parent 2']);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      `/catalog/categories?focus=${ancestor(1).id}`,
      `/catalog/categories?focus=${ancestor(2).id}`,
    ]);
    expect(rowOf('retail').textContent).not.toContain('more');
  });

  it('shows at most three parents, then how many more', async () => {
    visibility = [
      {
        channelId: RETAIL,
        code: 'retail',
        assigned: true,
        channelHasCategoryAssignments: true,
        unassignedAncestors: [1, 2, 3, 4, 5].map(ancestor),
      },
    ];
    renderZone();
    await waitFor(() => expect(rowOf('retail').textContent).toContain('and 2 more'));
    const links = within(rowOf('retail')).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Parent 1', 'Parent 2', 'Parent 3']);
  });

  it('shows no note without catalog:read, and does not ask for the visibility', async () => {
    visibility = [
      {
        channelId: RETAIL,
        code: 'retail',
        assigned: true,
        channelHasCategoryAssignments: true,
        unassignedAncestors: [ancestor(1)],
      },
    ];
    renderZone(['sales_channels:read']);
    await waitFor(() => expect(rowOf('retail')).toBeDefined());
    expect(rowOf('retail').textContent).not.toContain('hidden on');
    expect(getSpy).not.toHaveBeenCalledWith(VISIBILITY_URL);
  });

  it('shows no note and no error when the visibility read fails', async () => {
    visibility = new Error('boom');
    const container = renderZone();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
    await waitFor(() => expect(rowOf('retail')).toBeDefined());
    expect(container.textContent).not.toContain('hidden on');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('asks before the first category assignment on a channel, and cancelling writes nothing', async () => {
    renderZone();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
    await pickAndAdd('export');
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('first on export');
    expect(dialog.textContent).toContain('restricts export');
    fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('adds after the operator confirms the first assignment', async () => {
    renderZone();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
    await pickAndAdd('export');
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'categoryChannels.firstAssignment.confirm' }));
    await waitFor(() =>
      expect(putSpy).toHaveBeenCalledWith(
        `/api/v1/admin/sales-channels/export/category/${CATEGORY_ID}`,
        {},
      ),
    );
  });

  it('adds without asking on a channel that already has category assignments, then reads the visibility again', async () => {
    renderZone();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
    const before = getSpy.mock.calls.filter(([url]) => url === VISIBILITY_URL).length;
    await pickAndAdd('b2b');
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() =>
      expect(getSpy.mock.calls.filter(([url]) => url === VISIBILITY_URL).length).toBe(before + 1),
    );
  });

  it('announces an add and a remove politely, and keeps focus inside the list', async () => {
    renderZone();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
    await pickAndAdd('b2b');
    const status = await waitFor(() => {
      const found = [...document.querySelectorAll('[role="status"]')].find((node) =>
        node.textContent?.includes('added to b2b'),
      );
      expect(found).toBeDefined();
      return found as HTMLElement;
    });
    const list = document.querySelector('ul')!;
    await waitFor(() => expect(list.contains(document.activeElement)).toBe(true));

    await act(async () => {
      fireEvent.click(within(rowOf('b2b')).getByRole('button', { name: 'membership.action.remove' }));
    });
    await waitFor(() => expect(status.textContent).toContain('removed from b2b'));
    await waitFor(() =>
      expect(document.querySelector('ul')!.contains(document.activeElement)).toBe(true),
    );
  });

  it('is read-only without the write permissions', async () => {
    const container = renderZone(['sales_channels:read', 'catalog:read']);
    await waitFor(() => expect(rowOf('retail')).toBeDefined());
    expect(container.querySelector('select')).toBeNull();
    expect(container.querySelector('button')).toBeNull();
  });
});
