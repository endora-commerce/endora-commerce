import { describe, expect, it } from 'vitest';
import {
  editorShownTab,
  editorTabLabels,
  tabsPreviewUiForSelection,
  editorTabsPreviewUi,
  getEditorTabsPreviewFromUi,
  resolveTabsPanelForItem,
} from './editor-tabs-preview.js';

/** `specs/199-page-builder-instance-batch/` US2 — the tab previewed in the editor, never in the page's data. */

type Item = { type: string; props: Record<string, unknown> };

const text = (id: string): Item => ({ type: 'cms.Text', props: { id } });
const column = (id: string, content: Item[]): Item => ({ type: 'cms.Column', props: { id, content } });
const row = (id: string, columns: Item[]): Item => ({ type: 'cms.Row', props: { id, columns } });

const deep = text('text-deep');
const col = column('col-1', [deep]);
const peopleRow = row('row-1', [col]);
const intro = text('text-intro');
const tabs: Item = {
  type: 'cms.Tabs',
  props: { id: 'tabs-1', items: [{ label: 'Sprzedaż', panel: [intro] }, { label: '', panel: [peopleRow] }] },
};
const section: Item = { type: 'cms.Section', props: { id: 'sec-1', content: [tabs] } };

const parents: Record<string, Item> = {
  'text-deep': col,
  'col-1': peopleRow,
  'row-1': tabs,
  'text-intro': tabs,
  'tabs-1': section,
};
const getParentById = (id: string) => parents[id];

describe('editor tabs preview', () => {
  it('reads the previewed tab from the editor ui, nothing when none was chosen', () => {
    expect(getEditorTabsPreviewFromUi({ tabsPreview: { 'tabs-1': 2 } }, 'tabs-1')).toBe(2);
    expect(getEditorTabsPreviewFromUi({ tabsPreview: { 'tabs-1': 2 } }, 'tabs-2')).toBeUndefined();
    expect(getEditorTabsPreviewFromUi(undefined, 'tabs-1')).toBeUndefined();
    expect(getEditorTabsPreviewFromUi({ tabsPreview: { 'tabs-1': -1 } }, 'tabs-1')).toBeUndefined();
  });

  it('writes one block choice and keeps the others', () => {
    expect(editorTabsPreviewUi({ tabsPreview: { a: 1 } }, 'b', 3)).toEqual({ tabsPreview: { a: 1, b: 3 } });
    expect(editorTabsPreviewUi(undefined, 'a', -2)).toEqual({ tabsPreview: { a: 0 } });
  });

  it('names the tabs as the canvas does, an empty label as "Tab n"', () => {
    expect(editorTabLabels(tabs)).toEqual(['Sprzedaż', 'Tab 2']);
    expect(editorTabLabels({ type: 'cms.Tabs', props: {} })).toEqual([]);
  });

  it('finds the tab panel of a block at any depth', () => {
    expect(resolveTabsPanelForItem('text-intro', getParentById)).toEqual({ tabsId: 'tabs-1', index: 0 });
    expect(resolveTabsPanelForItem('col-1', getParentById)).toEqual({ tabsId: 'tabs-1', index: 1 });
    expect(resolveTabsPanelForItem('text-deep', getParentById)).toEqual({ tabsId: 'tabs-1', index: 1 });
  });

  it('nothing for the tabs block itself or a block outside every tab', () => {
    expect(resolveTabsPanelForItem('tabs-1', getParentById)).toBeNull();
    expect(resolveTabsPanelForItem('sec-1', getParentById)).toBeNull();
  });

  it('the canvas shows the chosen tab, else the default one, within the tabs', () => {
    expect(editorShownTab(undefined, tabs)).toBe(0);
    expect(editorShownTab({ tabsPreview: { 'tabs-1': 1 } }, tabs)).toBe(1);
    expect(editorShownTab({ tabsPreview: { 'tabs-1': 7 } }, tabs)).toBe(1);
    expect(editorShownTab(undefined, { type: 'cms.Tabs', props: { ...tabs.props, defaultTab: 1 } })).toBe(1);
  });

  it('selecting a block in a hidden tab opens that tab; a shown one or one outside the tabs changes nothing', () => {
    const getItemById = (id: string) => (id === 'tabs-1' ? tabs : undefined);
    expect(tabsPreviewUiForSelection(undefined, 'text-deep', getParentById, getItemById)).toEqual({ tabsPreview: { 'tabs-1': 1 } });
    expect(tabsPreviewUiForSelection(undefined, 'text-intro', getParentById, getItemById)).toBeNull();
    expect(tabsPreviewUiForSelection({ tabsPreview: { 'tabs-1': 1 } }, 'col-1', getParentById, getItemById)).toBeNull();
    expect(tabsPreviewUiForSelection(undefined, 'sec-1', getParentById, getItemById)).toBeNull();
  });
});
