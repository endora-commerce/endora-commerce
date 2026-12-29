import { useEffect, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { DetailSidebarLayout } from '../../../../packages/modules/quote_requests/src/admin/components/DetailSidebarLayout';

/**
 * Issue #943 — the quote request screen's tabs-and-sidebar grid. The sidebar is drawn once a
 * contributor fills it, which is after the screen has mounted; the layout used to return its
 * children bare without a sidebar and wrap them in the grid once one appeared, so React mounted
 * the children a second time — the Modify form with them, which sent every one of its requests
 * twice (the browser measurement at 1,000 lines). The element tree is now the same with and
 * without a sidebar: the children mount once.
 */
describe('DetailSidebarLayout', () => {
  function Child({ mounts }: { mounts: { count: number } }): ReactNode {
    useEffect(() => {
      mounts.count += 1;
    }, [mounts]);
    return <p data-testid="child">tabs</p>;
  }

  it('mounts its children exactly once when the sidebar appears, and keeps their element', () => {
    const mounts = { count: 0 };
    const { rerender, getByTestId } = render(
      <DetailSidebarLayout sidebar={null}>
        <Child mounts={mounts} />
      </DetailSidebarLayout>,
    );
    const before = getByTestId('child');
    expect(mounts.count).toBe(1);

    rerender(
      <DetailSidebarLayout sidebar={<aside>sidebar</aside>}>
        <Child mounts={mounts} />
      </DetailSidebarLayout>,
    );
    expect(mounts.count).toBe(1);
    expect(getByTestId('child')).toBe(before);
    expect(before.parentElement?.className).toContain('grid');

    rerender(
      <DetailSidebarLayout sidebar={null}>
        <Child mounts={mounts} />
      </DetailSidebarLayout>,
    );
    expect(mounts.count).toBe(1);
    expect(getByTestId('child')).toBe(before);
  });

  it('draws the grid only while there is a sidebar', () => {
    const { container, rerender } = render(
      <DetailSidebarLayout sidebar={null}>
        <p>tabs</p>
      </DetailSidebarLayout>,
    );
    expect(container.querySelector('.grid')).toBeNull();
    rerender(
      <DetailSidebarLayout sidebar={<aside>sidebar</aside>}>
        <p>tabs</p>
      </DetailSidebarLayout>,
    );
    expect(container.querySelector('.grid')).not.toBeNull();
    expect(container.querySelector('aside')?.textContent).toBe('sidebar');
  });
});
