import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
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
 * `catalog:read`. Without that code, or when the read fails, the list renders without notes —
 * and an add asks anyway, because whether the channel already has a category assigned is then
 * unknown (review of PR #2905). An add made while the read is still on its way waits for it.
 *
 * Part 3b: the section is contributed to `category.editor.immediate`, after the editor's Save row
 * among the sections that write at once, under an `h3`. Removing a channel's only assigned
 * category asks first, as the remove makes that channel show every category again; the section
 * lists the channels the category is not assigned on, and each Remove is named by its channel.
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
    'membership.action.removeFrom': 'remove from {code}',
    'membership.action.pickChannel': 'membership.action.pickChannel',
    'membership.defaultSuffix': '',
    'membership.announce.added': 'added to {code}',
    'membership.announce.removed': 'removed from {code}',
    'badge.systemDefault': 'badge.systemDefault',
    'status.inactive': 'status.inactive',
    'categoryChannels.description': 'categoryChannels.description',
    'categoryChannels.empty': 'categoryChannels.empty',
    'categoryChannels.hiddenByParents': 'hidden on {channel}:',
    'categoryChannels.moreParents.one': 'and {count} more',
    'categoryChannels.moreParents.other': 'and {count} more',
    'categoryChannels.firstAssignment.title': 'first on {channel}',
    'categoryChannels.firstAssignment.body': 'restricts {channel}',
    'categoryChannels.firstAssignment.confirm': 'categoryChannels.firstAssignment.confirm',
    'categoryChannels.lastAssignment.title': 'every category on {channel}',
    'categoryChannels.lastAssignment.body': 'only one on {channel}',
    'categoryChannels.lastAssignment.confirm': 'categoryChannels.lastAssignment.confirm',
    'categoryChannels.notAssignedOn': 'not assigned on: {channels}',
  },
};

const ALL_WRITE = ['sales_channels:read', 'sales_channels:write', 'catalog:read', 'catalog:write'];

interface Entry {
  channelId: string;
  code: string;
  assigned: boolean;
  channelHasCategoryAssignments: boolean;
  assignedCategoryCount: number;
  unassignedAncestors: { id: string; name: Record<string, string> }[];
}

let membership: { id: string; code: string }[];
let visibility: Entry[] | Error;
/** When set, a visibility read waits for it before it answers. */
let visibilityGate: Promise<void> | null;

function gate(): () => void {
  let open!: () => void;
  visibilityGate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return open;
}

function channel(id: string, code: string): Record<string, unknown> {
  return { id, code, name: { 'en-US': code }, active: true, systemDefault: code === 'retail' };
}

function renderZone(
  permissions: readonly string[] = ALL_WRITE,
  openCategory?: (categoryId: string) => void,
  bundle: Bundle = BUNDLE,
): HTMLElement {
  const { container } = renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/catalog/categories']}>
        <AdminZone
          name="category.editor.immediate"
          props={{ categoryId: CATEGORY_ID, ...(openCategory ? { openCategory } : {}) }}
        />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: [...permissions] }),
        presence: modulePresence({ present: ['sales_channels'] }),
        contributions: REGISTRY,
      },
    ),
    bundle,
  );
  return container;
}

const removeOf = (code: string): HTMLElement =>
  within(rowOf(code)).getByRole('button', { name: `remove from ${code}` });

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
      { channelId: RETAIL, code: 'retail', assigned: true, channelHasCategoryAssignments: true, assignedCategoryCount: 2, unassignedAncestors: [] },
      { channelId: B2B, code: 'b2b', assigned: false, channelHasCategoryAssignments: true, assignedCategoryCount: 4, unassignedAncestors: [] },
      { channelId: EXPORT, code: 'export', assigned: false, channelHasCategoryAssignments: false, assignedCategoryCount: 0, unassignedAncestors: [] },
    ];
    visibilityGate = null;
    getSpy.mockImplementation(async (url: string) => {
      if (url === VISIBILITY_URL) {
        if (visibilityGate) await visibilityGate;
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

  it('declares the member after the Save row, behind the read code, and not before it', () => {
    const zones = salesChannels.contributions.zones ?? [];
    const zone = zones.find((candidate) => candidate.zone === 'category.editor.immediate');
    expect(zone).toBeDefined();
    expect(zones.some((candidate) => candidate.zone === 'category.editor.after')).toBe(false);
    expect(zone!.match).toBeUndefined();
    expect(zone!.weight).toBe(100);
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

  it('heads the section with an h3, as the editor\'s other sections after the Save row', async () => {
    const container = renderZone();
    await waitFor(() => expect(container.textContent).toContain('retail'));
    const section = container.querySelector('section[data-slot="editor-section"]')!;
    expect(section.querySelector('h3')).toHaveTextContent('membership.title');
    expect(section.querySelector('h2')).toBeNull();
  });

  it('says in its description that removing a category also hides its subcategories unless it was the only one, in both languages', async () => {
    const read = (language: string): Record<string, string> =>
      JSON.parse(
        readFileSync(resolve(process.cwd(), `../packages/modules/sales_channels/i18n/${language}.json`), 'utf8'),
      ) as Record<string, string>;
    const en = read('en');
    const pl = read('pl');
    expect(en['categoryChannels.description']).toMatch(
      / Removing a category from a channel also hides its subcategories there, unless it was the channel's only assigned category\.$/,
    );
    expect(pl['categoryChannels.description']).toMatch(
      / Usunięcie kategorii z kanału ukrywa w nim także jej podkategorie, chyba że była jedyną kategorią przypisaną do tego kanału\.$/,
    );
    expect(en['categoryChannels.notAssignedOn']).toBe('Not assigned on: {channels}');
    expect(pl['categoryChannels.notAssignedOn']).toBe('Nieprzypisana w kanałach: {channels}');
    expect(en['categoryChannels.notShownOn']).toBeUndefined();
    expect(pl['membership.action.removeFrom']).toBe('Usuń z kanału {code}');
    const container = renderZone(ALL_WRITE, undefined, { sales_channels: { ...BUNDLE['sales_channels'], ...en } });
    await waitFor(() => expect(container.textContent).toContain('also hides its subcategories'));
  });

  it('names each Remove by its channel', async () => {
    renderZone();
    await waitFor(() => expect(removeOf('retail')).toBeDefined());
    expect(removeOf('retail').textContent).toBe('membership.action.remove');
  });

  it('lists the channels the category is not assigned on: unassigned where the channel has category assignments', async () => {
    visibility = [
      ...(visibility as Entry[]).filter((entry) => entry.code !== 'export'),
      { channelId: EXPORT, code: 'export', assigned: false, channelHasCategoryAssignments: true, assignedCategoryCount: 1, unassignedAncestors: [] },
    ];
    renderZone();
    const line = await screen.findByText(/^not assigned on:/);
    expect(line.textContent).toBe('not assigned on: b2b and export');
  });

  it('leaves out a channel with no category assignment, which shows every category', async () => {
    renderZone();
    const line = await screen.findByText(/^not assigned on:/);
    expect(line.textContent).toBe('not assigned on: b2b');
  });

  it('says nothing about where the category is not shown when it is shown everywhere', async () => {
    visibility = (visibility as Entry[]).filter((entry) => entry.code !== 'b2b');
    const container = renderZone();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
    await waitFor(() => expect(rowOf('retail')).toBeDefined());
    expect(container.textContent).not.toContain('not assigned on');
  });

  it('says nothing about where the category is not shown without catalog:read', async () => {
    const container = renderZone(['sales_channels:read']);
    await waitFor(() => expect(rowOf('retail')).toBeDefined());
    expect(container.textContent).not.toContain('not assigned on');
  });

  it('names every unassigned parent, root first, each a link to its category', async () => {
    visibility = [
      {
        channelId: RETAIL,
        code: 'retail',
        assigned: true,
        channelHasCategoryAssignments: true,
        assignedCategoryCount: 2,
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
        assignedCategoryCount: 2,
        unassignedAncestors: [1, 2, 3, 4, 5].map(ancestor),
      },
    ];
    renderZone();
    await waitFor(() => expect(rowOf('retail').textContent).toContain('and 2 more'));
    const links = within(rowOf('retail')).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Parent 1', 'Parent 2', 'Parent 3']);
  });

  it('opens a parent in the category editor when the editor offers openCategory, asking nothing itself', async () => {
    visibility = [
      {
        channelId: RETAIL,
        code: 'retail',
        assigned: true,
        channelHasCategoryAssignments: true,
        assignedCategoryCount: 2,
        unassignedAncestors: [ancestor(1), ancestor(2)],
      },
    ];
    const openCategory = vi.fn();
    renderZone(ALL_WRITE, openCategory);
    await waitFor(() => expect(rowOf('retail').textContent).toContain('hidden on retail:'));
    const links = within(rowOf('retail')).getAllByRole('link');
    // The editor's own unsaved-changes guard asks, so the link opts out of the generic one.
    for (const link of links) expect(link.hasAttribute('data-own-unsaved-guard')).toBe(true);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    links[1]!.dispatchEvent(click);
    expect(openCategory).toHaveBeenCalledWith(ancestor(2).id);
    expect(click.defaultPrevented).toBe(true);
  });

  it('keeps the plain tree links, without the guard opt-out, when the editor offers no openCategory', async () => {
    visibility = [
      {
        channelId: RETAIL,
        code: 'retail',
        assigned: true,
        channelHasCategoryAssignments: true,
        assignedCategoryCount: 2,
        unassignedAncestors: [ancestor(1)],
      },
    ];
    renderZone();
    await waitFor(() => expect(rowOf('retail').textContent).toContain('hidden on retail:'));
    const link = within(rowOf('retail')).getByRole('link');
    expect(link.hasAttribute('data-own-unsaved-guard')).toBe(false);
  });

  it('says what an unassigned category shows instead of the product wording', async () => {
    membership = [];
    const container = renderZone();
    await waitFor(() => expect(container.textContent).toContain('categoryChannels.empty'));
    expect(container.textContent).not.toContain('membership.empty');
  });

  it('shows no note without catalog:read, and does not ask for the visibility', async () => {
    visibility = [
      {
        channelId: RETAIL,
        code: 'retail',
        assigned: true,
        channelHasCategoryAssignments: true,
        assignedCategoryCount: 2,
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

  it('opens the question with focus on Cancel, as a destructive one', async () => {
    renderZone();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
    await pickAndAdd('export');
    const dialog = await screen.findByRole('dialog');
    const cancel = within(dialog).getByRole('button', { name: /cancel/i });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    const confirmButton = within(dialog).getByRole('button', { name: 'categoryChannels.firstAssignment.confirm' });
    expect(confirmButton.className.split(/\s+/)).toContain('bg-destructive');
  });

  it('waits for a visibility read still on its way, then asks when the channel has no category', async () => {
    const open = gate();
    renderZone();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
    await pickAndAdd('export');
    // Nothing is written and nothing asked while the answer is unknown.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(putSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => open());
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('first on export');
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('asks when the channel lost its only category and the read after the remove has not landed yet', async () => {
    renderZone();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
    await waitFor(() => expect(removeOf('retail')).toBeDefined());
    // After the remove, retail has no category assigned; the read that says so is held back.
    visibility = [
      { channelId: RETAIL, code: 'retail', assigned: false, channelHasCategoryAssignments: false, assignedCategoryCount: 0, unassignedAncestors: [] },
    ];
    const open = gate();
    await act(async () => {
      fireEvent.click(removeOf('retail'));
    });
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(1));
    await pickAndAdd('retail');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(putSpy).not.toHaveBeenCalled();
    await act(async () => open());
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('first on retail');
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('asks anyway when the visibility read failed', async () => {
    visibility = new Error('boom');
    renderZone();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
    await pickAndAdd('b2b');
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('first on b2b');
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('asks anyway without catalog:read, which leaves the visibility unread', async () => {
    renderZone(['sales_channels:read', 'sales_channels:write', 'catalog:write']);
    await pickAndAdd('b2b');
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('first on b2b');
    expect(getSpy).not.toHaveBeenCalledWith(VISIBILITY_URL);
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
    // Focused by script, where `:focus-visible` need not match, so the ring follows a marker the
    // write sets and the next blur clears (review of PR #2905).
    await waitFor(() => expect(list.hasAttribute('data-focused-by-write')).toBe(true));
    expect(list.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['data-[focused-by-write]:ring-2', 'data-[focused-by-write]:ring-ring', 'focus-visible:ring-2']),
    );
    act(() => list.blur());
    expect(list.hasAttribute('data-focused-by-write')).toBe(false);

    await act(async () => {
      fireEvent.click(removeOf('b2b'));
    });
    await waitFor(() => expect(status.textContent).toContain('removed from b2b'));
    await waitFor(() =>
      expect(document.querySelector('ul')!.contains(document.activeElement)).toBe(true),
    );
  });

  describe('removing a channel\'s only assigned category', () => {
    function onlyOnRetail(): void {
      visibility = (visibility as Entry[]).map((entry) =>
        entry.code === 'retail' ? { ...entry, assignedCategoryCount: 1 } : entry,
      );
    }

    it('asks first, naming the channel, and cancelling writes nothing', async () => {
      onlyOnRetail();
      renderZone();
      await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
      await waitFor(() => expect(removeOf('retail')).toBeDefined());
      fireEvent.click(removeOf('retail'));
      const dialog = await screen.findByRole('dialog');
      expect(dialog.textContent).toContain('every category on retail');
      expect(dialog.textContent).toContain('only one on retail');
      fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(deleteSpy).not.toHaveBeenCalled();
    });

    it('opens the question with focus on Cancel, as a destructive one, and removes on confirm', async () => {
      onlyOnRetail();
      renderZone();
      await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
      await waitFor(() => expect(removeOf('retail')).toBeDefined());
      fireEvent.click(removeOf('retail'));
      const dialog = await screen.findByRole('dialog');
      const cancel = within(dialog).getByRole('button', { name: /cancel/i });
      await waitFor(() => expect(document.activeElement).toBe(cancel));
      const confirmButton = within(dialog).getByRole('button', { name: 'categoryChannels.lastAssignment.confirm' });
      expect(confirmButton.className.split(/\s+/)).toContain('bg-destructive');
      fireEvent.click(confirmButton);
      await waitFor(() =>
        expect(deleteSpy).toHaveBeenCalledWith(`/api/v1/admin/sales-channels/retail/category/${CATEGORY_ID}`),
      );
    });

    it('removes without asking when the channel has other categories assigned', async () => {
      renderZone();
      await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
      await waitFor(() => expect(removeOf('retail')).toBeDefined());
      await act(async () => {
        fireEvent.click(removeOf('retail'));
      });
      await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('waits for a visibility read still on its way, then asks', async () => {
      onlyOnRetail();
      const open = gate();
      renderZone();
      await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
      await waitFor(() => expect(removeOf('retail')).toBeDefined());
      fireEvent.click(removeOf('retail'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(deleteSpy).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
      await act(async () => open());
      const dialog = await screen.findByRole('dialog');
      expect(dialog.textContent).toContain('every category on retail');
      expect(deleteSpy).not.toHaveBeenCalled();
    });

    it('asks anyway when the visibility read failed', async () => {
      visibility = new Error('boom');
      renderZone();
      await waitFor(() => expect(getSpy).toHaveBeenCalledWith(VISIBILITY_URL));
      await waitFor(() => expect(removeOf('retail')).toBeDefined());
      fireEvent.click(removeOf('retail'));
      const dialog = await screen.findByRole('dialog');
      expect(dialog.textContent).toContain('every category on retail');
      expect(deleteSpy).not.toHaveBeenCalled();
    });

    it('asks anyway without catalog:read, which leaves the visibility unread', async () => {
      renderZone(['sales_channels:read', 'sales_channels:write', 'catalog:write']);
      await waitFor(() => expect(removeOf('retail')).toBeDefined());
      fireEvent.click(removeOf('retail'));
      const dialog = await screen.findByRole('dialog');
      expect(dialog.textContent).toContain('every category on retail');
      expect(getSpy).not.toHaveBeenCalledWith(VISIBILITY_URL);
      expect(deleteSpy).not.toHaveBeenCalled();
    });
  });

  it('is read-only without the write permissions', async () => {
    const container = renderZone(['sales_channels:read', 'catalog:read']);
    await waitFor(() => expect(rowOf('retail')).toBeDefined());
    expect(container.querySelector('select')).toBeNull();
    expect(container.querySelector('button')).toBeNull();
  });
});
