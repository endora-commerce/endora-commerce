import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installGet, renderRfqDetail } from './rfq-reference-fixtures';

/**
 * Issue #2002 — the Modify tab's line grid overflowed its card: its seven
 * column tracks (~950 px with the gaps and the actions) switched on at the
 * viewport's `md:` breakpoint, while the card is narrower than the viewport by
 * the navigation and, when shown, the sidebar zone. Nothing contained the
 * overflow either: the tab drops `overflow-hidden` while Modify is open so the
 * product picker's options are not clipped.
 *
 * The tracks are keyed to the **lines section's own width** now (a CSS size
 * container): the full row where the section holds it, two columns of labelled
 * cells where it holds two, one below that. jsdom lays nothing out, so this
 * file holds the structure; the measured check (scrollWidth against the card at
 * 1280 and 1024 px, sidebar shown) is the reviewer's Playwright run on the PR.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return {
    ...actual,
    CustomFieldValuesPanel: () => null,
    ProductPicker: (props: { ariaLabel?: string }) => (
      <button type="button" aria-label={props.ariaLabel}>
        picker
      </button>
    ),
  };
});

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');

const classes = (el: Element): string[] => el.className.split(/\s+/).filter(Boolean);
/** A class that switches at a viewport breakpoint (`md:…`, `lg:…`), as opposed to a container one (`@…:`). */
const viewportKeyed = (cls: string): boolean => /^(sm|md|lg|xl|2xl):/.test(cls);

async function openModify(): Promise<HTMLElement> {
  installGet(getSpy, {}, 'reject', postSpy);
  renderRfqDetail(RfqDetail);
  await userEvent.click(await screen.findByRole('tab', { name: /rfq\.detail\.tabs\.modify/ }));
  return screen.findByTestId('rfq-modify-panel');
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
});

describe('RfqDetail Modify — the line grid fits its card (issue #2002)', () => {
  it('makes the lines section a size container the grid is keyed to', async () => {
    const panel = await openModify();
    const header = within(panel).getByTestId('rfq-modify-columns');
    const container = header.closest('.\\@container');
    expect(container, 'the column heads sit in a size container').not.toBeNull();
    const line = within(panel).getByRole('group', { name: 'Widget' });
    expect(container!.contains(line)).toBe(true);
  });

  it('switches the column tracks on the container width, never on the viewport', async () => {
    const panel = await openModify();
    const header = within(panel).getByTestId('rfq-modify-columns');
    const line = within(panel).getByRole('group', { name: 'Widget' });
    for (const el of [header, line]) {
      expect(classes(el).filter(viewportKeyed), el.outerHTML.slice(0, 160)).toEqual([]);
      expect(classes(el).some((cls) => /^@[^:]+:grid-cols-\[/.test(cls)), el.outerHTML.slice(0, 160)).toBe(true);
    }
    // The heads show only where the full row does.
    expect(classes(header)).toContain('hidden');
    expect(classes(header).some((cls) => /^@[^:]+:grid$/.test(cls))).toBe(true);
  });

  it('lets every track shrink below its content where the row wraps, so no cell pushes the card', async () => {
    const panel = await openModify();
    const line = within(panel).getByRole('group', { name: 'Widget' });
    const narrowTracks = classes(line).filter((cls) => /^(@[^:]+:)?grid-cols-/.test(cls) && !cls.includes('180px'));
    expect(narrowTracks.length).toBeGreaterThan(0);
    for (const cls of narrowTracks) expect(cls, cls).toMatch(/minmax\(0,1fr\)/);
  });

  it('names each cell visibly where the column heads are hidden, and only to the eye', async () => {
    const panel = await openModify();
    const line = within(panel).getByRole('group', { name: 'Widget' });
    for (const key of [
      'rfq.detail.modify.quantity',
      'rfq.detail.modify.agreedUnitPrice',
      'rfq.detail.modify.referenceDifference',
      'rfq.detail.reference.column.proposed',
      'rfq.detail.modify.lineTotal',
    ]) {
      const label = within(line).getByText(key, { selector: '[aria-hidden="true"]' });
      // Hidden where the heads show — the controls carry their own accessible names.
      expect(classes(label).some((cls) => /^@[^:]+:hidden$/.test(cls)), key).toBe(true);
    }
  });
});
