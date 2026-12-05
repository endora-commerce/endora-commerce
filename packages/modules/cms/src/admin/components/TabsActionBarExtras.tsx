'use client';

import { useEffect, useRef, type ReactElement } from 'react';
import { ActionBar } from '@puckeditor/core';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  editorShownTab,
  editorTabLabels,
  editorTabsPreviewUi,
  usePageBuilderPuck,
  type EditorTabsPreviewUi,
} from '@endora-commerce/page-builder-core/editor';
import { QuickTooltip } from '@endora-commerce/page-builder-admin';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { isPuckItemType, safeGetPuckItem } from './puck-safe.js';

/** A tab label in the action bar: long names are cut so the bar keeps its size. */
const LABEL_MAX = 24;

function shortLabel(label: string): string {
  return label.length > LABEL_MAX ? `${label.slice(0, LABEL_MAX - 1)}…` : label;
}

/**
 * `specs/199-page-builder-instance-batch/` US2 — the previous / next tab of a
 * `cms.Tabs` block in the editor canvas, shown while the block or a block in
 * one of its panels is selected (the carousels' `CarouselPreviewNav`). Only
 * the editor's ui state changes; "Tab shown at first" stays what the page
 * stores. Switching from a block inside a panel selects the tabs block, so the
 * bar stays on screen while that block's panel is hidden.
 */
export function TabsActionBarExtras({ tabsId }: { tabsId: string }): ReactElement | null {
  const t = useTranslation('cms');
  const dispatch = usePageBuilderPuck((s) => s.dispatch);
  const getItemById = usePageBuilderPuck((s) => s.getItemById);
  const getSelectorForId = usePageBuilderPuck((s) => s.getSelectorForId);
  const ui = usePageBuilderPuck((s) => s.appState.ui) as EditorTabsPreviewUi;
  const selectedId = usePageBuilderPuck((s) => s.selectedItem?.props.id);
  const tabs = safeGetPuckItem(getItemById, tabsId);
  const isTabs = isPuckItemType(tabs, 'cms.Tabs');
  const labels = isTabs ? editorTabLabels(tabs) : [];
  const shown = isTabs ? editorShownTab(ui, tabs) : 0;
  const defaultTab = isTabs ? tabs.props.defaultTab : undefined;

  // A new "Tab shown at first" is shown in the canvas, so the bar's count follows it.
  const lastDefault = useRef(defaultTab);
  useEffect(() => {
    if (lastDefault.current === defaultTab) return;
    lastDefault.current = defaultTab;
    if (typeof defaultTab === 'number') {
      dispatch({ type: 'setUi', ui: editorTabsPreviewUi(ui, tabsId, defaultTab) as never, recordHistory: false });
    }
  }, [defaultTab, dispatch, tabsId, ui]);

  if (!isTabs || labels.length <= 1) return null;

  const go = (direction: -1 | 1): void => {
    const next = (shown + direction + labels.length) % labels.length;
    const selector = selectedId !== tabsId ? getSelectorForId(tabsId) : undefined;
    dispatch({
      type: 'setUi',
      ui: { ...editorTabsPreviewUi(ui, tabsId, next), ...(selector ? { itemSelector: selector } : {}) } as never,
      recordHistory: false,
    });
  };

  const previousLabel = t('pageBuilder.tabs.previous');
  const nextLabel = t('pageBuilder.tabs.next');
  const position = t('pageBuilder.tabs.position', {
    current: shown + 1,
    count: labels.length,
    name: shortLabel(labels[shown] ?? ''),
  });

  return (
    <>
      <QuickTooltip text={previousLabel}>
        <ActionBar.Action label={previousLabel} onClick={(): void => go(-1)}>
          <ChevronLeft size={16} />
        </ActionBar.Action>
      </QuickTooltip>
      <ActionBar.Label label={position} />
      <QuickTooltip text={nextLabel}>
        <ActionBar.Action label={nextLabel} onClick={(): void => go(1)}>
          <ChevronRight size={16} />
        </ActionBar.Action>
      </QuickTooltip>
    </>
  );
}
