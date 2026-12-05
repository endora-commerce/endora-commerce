'use client';

import { useEffect } from 'react';
import { useGetPuck } from '@puckeditor/core';
import { usePageBuilderPuck } from './use-page-builder-puck.js';

/**
 * The tab a `cms.Tabs` block shows in the editor canvas
 * (`specs/199-page-builder-instance-batch/` US2). The canvas cannot switch a
 * tab with a click — Puck takes the click to select the block — so the action
 * bar switches it. The choice is the editor's only: it lives on Puck's
 * `appState.ui`, beside the carousels' preview pages, and never reaches the
 * page's data; `defaultTab` ("Tab shown at first") stays what the shopper sees.
 */

export const TABS_TYPE = 'cms.Tabs';

export type EditorTabsPreviewUi = {
  tabsPreview?: Record<string, number>;
};

type PuckLikeItem = { type?: unknown; props?: Record<string, unknown> } | null | undefined;

/** The previewed tab of a block, `undefined` when none was chosen in this session. */
export function getEditorTabsPreviewFromUi(ui: EditorTabsPreviewUi | undefined, tabsId: string): number | undefined {
  const value = ui?.tabsPreview?.[tabsId];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** The `setUi` payload that previews tab `index` of `tabsId`, the other blocks' choices kept. */
export function editorTabsPreviewUi(ui: EditorTabsPreviewUi | undefined, tabsId: string, index: number): EditorTabsPreviewUi {
  return { tabsPreview: { ...(ui?.tabsPreview ?? {}), [tabsId]: Math.max(0, Math.trunc(index)) } };
}

/** The tab labels of a `cms.Tabs` item, an unnamed tab as "Tab n" (the canvas' own fallback). */
export function editorTabLabels(item: PuckLikeItem): string[] {
  const items = item?.props?.items;
  if (!Array.isArray(items)) return [];
  return items.map((entry, index) => {
    const label = (entry as { label?: unknown } | null)?.label;
    return typeof label === 'string' && label.trim() !== '' ? label : `Tab ${index + 1}`;
  });
}

function panelHolds(panel: unknown, id: string): boolean {
  return Array.isArray(panel) && panel.some((block) => (block as PuckLikeItem)?.props?.id === id);
}

/**
 * The `cms.Tabs` block whose panel holds the item — at any depth — and that
 * panel's index; `null` outside every tab panel. Walks up through Puck's
 * parent index, so a block inside a row inside a tab is found as well.
 */
export function resolveTabsPanelForItem(
  itemId: string,
  getParentById: (id: string) => PuckLikeItem,
): { tabsId: string; index: number } | null {
  let child = itemId;
  for (let depth = 0; depth < 64; depth += 1) {
    const parent = getParentById(child);
    const parentId = parent?.props?.id;
    if (!parent || typeof parentId !== 'string') return null;
    if (parent.type === TABS_TYPE) {
      const items = parent.props?.items;
      const index = Array.isArray(items) ? items.findIndex((entry) => panelHolds((entry as { panel?: unknown } | null)?.panel, child)) : -1;
      return index >= 0 ? { tabsId: parentId, index } : null;
    }
    child = parentId;
  }
  return null;
}

/** The tab a block's canvas shows: the editor's choice, else "Tab shown at first" — both kept within the tabs. */
export function editorShownTab(ui: EditorTabsPreviewUi | undefined, tabs: PuckLikeItem): number {
  const tabsId = tabs?.props?.id;
  const count = editorTabLabels(tabs).length;
  const chosen = typeof tabsId === 'string' ? getEditorTabsPreviewFromUi(ui, tabsId) : undefined;
  const stored = tabs?.props?.defaultTab;
  const index = chosen ?? (typeof stored === 'number' && Number.isFinite(stored) ? Math.trunc(stored) : 0);
  return Math.max(0, Math.min(index, Math.max(0, count - 1)));
}

/**
 * The `setUi` payload that shows the selected block's tab, or `null` when the
 * selection is outside every tab panel or its tab is already shown. Selecting
 * a block in a hidden tab — in the outline, say — opens that tab.
 */
export function tabsPreviewUiForSelection(
  ui: EditorTabsPreviewUi | undefined,
  selectedId: string,
  getParentById: (id: string) => PuckLikeItem,
  getItemById: (id: string) => PuckLikeItem,
): EditorTabsPreviewUi | null {
  const hit = resolveTabsPanelForItem(selectedId, getParentById);
  if (!hit) return null;
  if (editorShownTab(ui, getItemById(hit.tabsId)) === hit.index) return null;
  return editorTabsPreviewUi(ui, hit.tabsId, hit.index);
}

/** Opens the tab of whatever block is selected. Mount once inside `<Puck>`, beside the carousel bridge. */
export function EditorTabsPreviewSync(): null {
  const selectedId = usePageBuilderPuck((state) => {
    const id = state.selectedItem?.props?.id;
    return typeof id === 'string' ? id : null;
  });
  const dispatch = usePageBuilderPuck((state) => state.dispatch);
  const getPuck = useGetPuck();

  useEffect(() => {
    if (selectedId === null) return;
    const puck = getPuck();
    const next = tabsPreviewUiForSelection(
      puck.appState.ui as EditorTabsPreviewUi,
      selectedId,
      (id) => puck.getParentById(id),
      (id) => puck.getItemById(id),
    );
    // Custom key — not on Puck's UiState type; kept beside the built-in ui state, out of the history.
    if (next) dispatch({ type: 'setUi', ui: next as never, recordHistory: false });
  }, [selectedId, dispatch, getPuck]);

  return null;
}

/** The previewed tab of a block in the editor canvas, `undefined` when none was chosen. */
export function useEditorTabsPreview(tabsId: string | undefined): number | undefined {
  return usePageBuilderPuck((state) =>
    tabsId ? getEditorTabsPreviewFromUi(state.appState.ui as EditorTabsPreviewUi, tabsId) : undefined,
  );
}
