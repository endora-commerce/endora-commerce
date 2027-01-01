import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DetailHeaderActions, RowActionMenuItem } from '@endora-commerce/admin-kit/components';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';
import { expectNoAxeViolations } from '../helpers/axe';

/**
 * `specs/202-product-visibility-rules/` FR-102 — a menu entry that is unavailable **and says
 * why**: `RowActionMenuItem`'s `disabledReason`.
 *
 * A Radix `disabled` item is skipped by the arrow keys and takes no pointer, so a reason attached
 * to it reaches nobody using a keyboard or a screen reader (WCAG 2.1.1). An entry given a
 * `disabledReason` stays in the menu's arrow-key order, is announced as unavailable
 * (`aria-disabled`), carries the reason as its description and shows it as a second line, and
 * does nothing when chosen — the menu stays open on it. Its name is its label alone.
 */

const EN = shippedCoreBundle('en');
const MORE = EN.core!['common.action.more']!;
const REASON = 'Your role cannot do this. Ask an administrator.';

function Header(props: { onBlock?: () => void; onDelete?: () => void }): React.ReactNode {
  return (
    <DetailHeaderActions primary={null}>
      <RowActionMenuItem onSelect={props.onBlock}>Block</RowActionMenuItem>
      <RowActionMenuItem disabledReason={REASON}>Impersonate</RowActionMenuItem>
      <RowActionMenuItem onSelect={props.onDelete}>Delete</RowActionMenuItem>
    </DetailHeaderActions>
  );
}

async function openMenu(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole('button', { name: MORE }));
  return screen.findByRole('menu');
}

describe('RowActionMenuItem — disabledReason (FR-102)', () => {
  it('is reachable with the arrow keys, announced unavailable, named by its label and described by the reason', async () => {
    renderWithI18n(<Header />, EN);
    const menu = await openMenu();
    const entry = within(menu).getByRole('menuitem', { name: 'Impersonate' });

    expect(entry).toHaveAttribute('aria-disabled', 'true');
    expect(entry).toHaveAccessibleDescription(REASON);
    // The reason is on screen while the menu is open, not only to a screen reader.
    expect(within(entry).getByText(REASON)).toBeVisible();

    // Focus walks onto it from the entry before it, and on past it.
    const focused: Array<Element | null> = [];
    for (let i = 0; i < 3; i += 1) {
      await userEvent.keyboard('{ArrowDown}');
      focused.push(document.activeElement);
    }
    expect(focused).toContain(entry);
    expect(focused).toContain(within(menu).getByRole('menuitem', { name: 'Delete' }));
  });

  it('does nothing when chosen by keyboard or pointer, and the menu stays open on it', async () => {
    const onBlock = vi.fn();
    const onDelete = vi.fn();
    renderWithI18n(<Header onBlock={onBlock} onDelete={onDelete} />, EN);
    const menu = await openMenu();
    const entry = within(menu).getByRole('menuitem', { name: 'Impersonate' });

    await userEvent.click(entry);
    entry.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');

    expect(onBlock).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBe(menu);
  });

  it('leaves the other entries live', async () => {
    const onDelete = vi.fn();
    renderWithI18n(<Header onDelete={onDelete} />, EN);
    const menu = await openMenu();
    expect(within(menu).getByRole('menuitem', { name: 'Delete' })).not.toHaveAttribute('aria-disabled');
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Delete' }));
    await vi.waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));
  });

  it('has no axe violations in the open menu', async () => {
    renderWithI18n(<Header />, EN);
    // The menu itself: Radix hides the page behind it and adds focus guards there while it is open.
    await expectNoAxeViolations(await openMenu());
  });

  it('treats an empty reason as none: the entry is live and runs its action', async () => {
    const onImpersonate = vi.fn();
    renderWithI18n(
      <DetailHeaderActions primary={null}>
        <RowActionMenuItem disabledReason="" onSelect={onImpersonate}>
          Impersonate
        </RowActionMenuItem>
      </DetailHeaderActions>,
      EN,
    );
    const entry = within(await openMenu()).getByRole('menuitem', { name: 'Impersonate' });
    expect(entry).not.toHaveAttribute('aria-disabled');
    expect(entry).not.toHaveAttribute('aria-describedby');
    await userEvent.click(entry);
    await vi.waitFor(() => expect(onImpersonate).toHaveBeenCalledTimes(1));
  });

  it('cannot be combined with an action, asChild or destructive (type pins)', () => {
    const pins = (
      <>
        {/* @ts-expect-error — an entry that says why it is unavailable has no action. */}
        <RowActionMenuItem disabledReason={REASON} onSelect={() => undefined}>
          a
        </RowActionMenuItem>
        {/* @ts-expect-error — nor is it a link. */}
        <RowActionMenuItem disabledReason={REASON} asChild>
          <a href="/x">b</a>
        </RowActionMenuItem>
        {/* @ts-expect-error — nor destructive. */}
        <RowActionMenuItem disabledReason={REASON} destructive>
          c
        </RowActionMenuItem>
      </>
    );
    expect(pins).toBeTruthy();
  });
});

/**
 * Pins: `disabled` keeps its one meaning — Radix's own disabled item, skipped by the arrow keys and
 * the pointer, with an optional `title` — exactly as before `disabledReason` existed.
 */
describe('RowActionMenuItem — disabled and title, unchanged', () => {
  it('a disabled entry is announced unavailable, keeps its title, is skipped by the arrow keys and does nothing', async () => {
    const onPaused = vi.fn();
    renderWithI18n(
      <DetailHeaderActions primary={null}>
        <RowActionMenuItem onSelect={() => undefined}>Block</RowActionMenuItem>
        <RowActionMenuItem disabled title="Already running" onSelect={onPaused}>
          Impersonate
        </RowActionMenuItem>
        <RowActionMenuItem onSelect={() => undefined}>Delete</RowActionMenuItem>
      </DetailHeaderActions>,
      EN,
    );
    const menu = await openMenu();
    const entry = within(menu).getByRole('menuitem', { name: 'Impersonate' });
    expect(entry).toHaveAttribute('aria-disabled', 'true');
    expect(entry).toHaveAttribute('data-disabled');
    expect(entry).toHaveAttribute('title', 'Already running');
    expect(entry).not.toHaveAttribute('aria-describedby');

    const focused: Array<Element | null> = [];
    for (let i = 0; i < 4; i += 1) {
      await userEvent.keyboard('{ArrowDown}');
      focused.push(document.activeElement);
    }
    expect(focused).not.toContain(entry);
    await userEvent.click(entry);
    expect(onPaused).not.toHaveBeenCalled();
  });
});
