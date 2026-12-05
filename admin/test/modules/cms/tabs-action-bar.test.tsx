import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

/**
 * `specs/199-page-builder-instance-batch/` US2 — the tab switcher in the
 * page builder's action bar. It changes only the editor's ui state (never the
 * page's data, never the history) and, used from a block inside a panel,
 * selects the tabs block so the bar stays while that panel is hidden.
 */

type Item = { type: string; props: Record<string, unknown> };

const state = vi.hoisted(() => ({
  ui: {} as Record<string, unknown>,
  selectedId: 'tabs-1' as string,
  tabs: null as unknown as Item,
  dispatch: vi.fn(),
}));

vi.mock('@endora-commerce/page-builder-core/editor', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    usePageBuilderPuck: (selector: (s: unknown) => unknown) =>
      selector({
        dispatch: state.dispatch,
        getItemById: (id: string) => (id === 'tabs-1' ? state.tabs : undefined),
        getSelectorForId: (id: string) => (id === 'tabs-1' ? { zone: 'sec-1:content', index: 0 } : undefined),
        appState: { ui: state.ui },
        selectedItem: { type: 'x', props: { id: state.selectedId } },
      }),
  };
});

// The bar's texts come from the cms bundle; the English one, with its `{name}` placeholders filled.
vi.mock('@endora-commerce/admin-kit/i18n', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const bundle = JSON.parse(readFileSync(resolve(__dirname, '../../../../packages/modules/cms/i18n/en.json'), 'utf8')) as Record<string, string>;
  const t = (key: string, values: Record<string, unknown> = {}) =>
    (bundle[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ''));
  return { ...actual, useTranslation: () => t };
});

const { TabsActionBarExtras } = await import('../../../../packages/modules/cms/src/admin/components/TabsActionBarExtras');

function tabsWith(labels: string[], defaultTab = 0): Item {
  return { type: 'cms.Tabs', props: { id: 'tabs-1', defaultTab, items: labels.map((label) => ({ label, panel: [] })) } };
}

beforeEach(() => {
  state.ui = {};
  state.selectedId = 'tabs-1';
  state.dispatch.mockReset();
});

describe('tabs action bar', () => {
  it('shows the shown tab and its name; the next arrow previews the following tab in the ui only', () => {
    state.tabs = tabsWith(['Sprzedaż', 'Serwis', 'Eksport'], 1);
    render(<TabsActionBarExtras tabsId="tabs-1" />);
    expect(screen.getByText('2 / 3: Serwis')).toBeTruthy();
    fireEvent.click(screen.getByTitle('Next tab'));
    expect(state.dispatch).toHaveBeenCalledWith({ type: 'setUi', ui: { tabsPreview: { 'tabs-1': 2 } }, recordHistory: false });
  });

  it('the previous arrow wraps to the last tab', () => {
    state.tabs = tabsWith(['A', 'B', 'C']);
    state.ui = { tabsPreview: { 'tabs-1': 0 } };
    render(<TabsActionBarExtras tabsId="tabs-1" />);
    fireEvent.click(screen.getByTitle('Previous tab'));
    expect(state.dispatch).toHaveBeenCalledWith(expect.objectContaining({ ui: { tabsPreview: { 'tabs-1': 2 } } }));
  });

  it('from a block inside a panel it also selects the tabs block', () => {
    state.tabs = tabsWith(['A', 'B']);
    state.selectedId = 'col-1';
    render(<TabsActionBarExtras tabsId="tabs-1" />);
    fireEvent.click(screen.getByTitle('Next tab'));
    expect(state.dispatch).toHaveBeenCalledWith({
      type: 'setUi',
      ui: { tabsPreview: { 'tabs-1': 1 }, itemSelector: { zone: 'sec-1:content', index: 0 } },
      recordHistory: false,
    });
  });

  it('nothing with a single tab', () => {
    state.tabs = tabsWith(['Only']);
    const { container } = render(<TabsActionBarExtras tabsId="tabs-1" />);
    expect(container.textContent).toBe('');
  });
});
