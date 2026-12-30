import { useEffect, useState, type ReactNode } from 'react';
import { expect } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import {
  recordTabComponent,
  zoneComponent,
  type AdminContributions,
} from '@endora-commerce/admin-kit/contributions';
import { AdminContributionsProvider } from '@endora-commerce/admin-kit/zones';

/**
 * A detail screen whose sidebar zone is filled after its tabs are on screen
 * (issue #3717): the open tab must stay mounted. The tab is a stand-in with
 * state of its own, so its mounts are counted and its text would be lost.
 */

type Registry = readonly { readonly moduleId: string; readonly contributions: AdminContributions }[];

export const LATE_SIDEBAR_MODULE = 'late_sidebar';
export const LATE_SIDEBAR_TAB = `${LATE_SIDEBAR_MODULE}.draft`;

export function lateSidebar(
  sidebarZone: 'order.detail.sidebar' | 'project.detail.sidebar' | 'quote_request.detail.sidebar',
  tabsZone: 'order.detail.tabs' | 'project.detail.tabs' | 'quote_request.detail.tabs',
): {
  /** Gives the screen inside it the tab, and the sidebar's contribution later. */
  readonly LateSidebar: (props: { children: ReactNode }) => ReactNode;
  /** Types in the open tab, fills the sidebar, and expects the same tab with its text, mounted once. */
  readonly expectTabKept: () => Promise<void>;
} {
  let mounts = 0;
  let fill = (): void => undefined;
  function DraftTab(): ReactNode {
    const [text, setText] = useState('');
    useEffect(() => {
      mounts += 1;
    }, []);
    return <input aria-label="Draft text" value={text} onChange={(event): void => setText(event.target.value)} />;
  }
  function Sidebar(): ReactNode {
    return <p>late sidebar</p>;
  }
  const tab = recordTabComponent(tabsZone, () => Promise.resolve({ default: DraftTab }), {
    tab: { id: LATE_SIDEBAR_TAB, labelKey: 'tab' },
  });
  const sidebar = zoneComponent(sidebarZone, () => Promise.resolve({ default: Sidebar }), {});
  const registry = (zones: NonNullable<AdminContributions['zones']>): Registry => [
    { moduleId: LATE_SIDEBAR_MODULE, contributions: { zones } },
  ];
  const empty = registry([tab]);
  const filled = registry([tab, sidebar]);
  return {
    LateSidebar: ({ children }) => {
      const [shown, setShown] = useState(false);
      fill = (): void => setShown(true);
      return <AdminContributionsProvider entries={shown ? filled : empty}>{children}</AdminContributionsProvider>;
    },
    expectTabKept: async () => {
      const input = await screen.findByRole('textbox', { name: 'Draft text' });
      fireEvent.change(input, { target: { value: 'half a sentence' } });
      expect(screen.queryByText('late sidebar')).toBeNull();
      act(() => fill());
      await screen.findByText('late sidebar');
      expect(screen.getByRole('textbox', { name: 'Draft text' })).toBe(input);
      expect(input).toHaveValue('half a sentence');
      expect(mounts).toBe(1);
    },
  };
}
