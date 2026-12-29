import { useEffect, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { DetailSidebarLayout } from '@endora-commerce/admin-kit/components';

/**
 * Issues #943 and #3717 — the tabs-and-sidebar grid of the order, quote request and project
 * screens. The sidebar is drawn once a contributor fills it, which can be after the screen has
 * mounted. The element tree is the same with and without it, so the tabs mount once: they send
 * their requests once and keep what was typed in them.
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

  it('takes a screen’s own gap, only while there is a sidebar', () => {
    const layout = (sidebar: ReactNode): ReactNode => (
      <DetailSidebarLayout sidebar={sidebar} className="gap-6">
        <p>tabs</p>
      </DetailSidebarLayout>
    );
    const { container, rerender } = render(layout(null));
    expect((container.firstElementChild as HTMLElement).className).toBe('');
    rerender(layout(<aside>sidebar</aside>));
    expect(container.firstElementChild).toHaveClass('grid', 'gap-6');
    expect(container.firstElementChild).not.toHaveClass('gap-x-6');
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
