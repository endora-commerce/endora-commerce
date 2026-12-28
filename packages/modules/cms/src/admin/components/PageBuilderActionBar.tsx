'use client';

import { createPortal } from 'react-dom';
import {
  Children,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react';
import { ActionBar } from '@puckeditor/core';
import { Columns2, LayoutGrid, Plus } from 'lucide-react';
import {
  ROW_LAYOUT_PRESETS,
  addColumnFitRow,
  addColumnFullWidth,
  applyRowLayoutPreset,
  type RowLayoutPresetId,
} from '@endora-commerce/cms-components/editor/row-layout-presets';
import type { RowProps } from '@endora-commerce/cms-components/schema/component-types';
import {
  usePageBuilderPuck,
  resolveContentSliderIdForItem,
  resolveTabsPanelForItem,
} from '@endora-commerce/page-builder-core/editor';
import { useActionBarTarget, QuickTooltip, wrapQuickTooltip } from '@endora-commerce/page-builder-admin';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { ContentSliderActionBarExtras } from './ContentSliderActionBarExtras.js';
import { SliderPreviewActionBarExtras } from './SliderPreviewActionBarExtras.js';
import { TabsActionBarExtras } from './TabsActionBarExtras.js';
import { isPuckItemType, safeGetPuckItem } from './puck-safe.js';

function RowLayoutFlyout({
  anchorRef,
  onClose,
  onSelect,
}: {
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onSelect: (presetId: RowLayoutPresetId) => void;
}): ReactElement | null {
  const { t, tPlural } = useTranslationContext();
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' });
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const doc = anchor.ownerDocument;
    setPortalRoot(doc.body);
    const rect = anchor.getBoundingClientRect();
    setStyle({
      position: 'fixed',
      top: rect.bottom + 6,
      left: rect.left,
      zIndex: 9999,
      visibility: 'visible',
    });
  }, [anchorRef]);

  useEffect(() => {
    const anchor = anchorRef.current;
    const doc = anchor?.ownerDocument ?? document;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    doc.addEventListener('pointerdown', onPointerDown);
    doc.addEventListener('keydown', onKeyDown);
    return (): void => {
      doc.removeEventListener('pointerdown', onPointerDown);
      doc.removeEventListener('keydown', onKeyDown);
    };
  }, [anchorRef, onClose]);

  if (!portalRoot) return null;

  return createPortal(
    <div ref={menuRef} className="pb-row-action-flyout" style={style} role="menu">
      <p className="pb-row-action-flyout__heading">{t('core', 'pageBuilder.rowActions.heading')}</p>
      {ROW_LAYOUT_PRESETS.map((preset) => (
        <button
          key={preset.id}
          type="button"
          className="pb-row-action-flyout__item"
          onClick={(): void => onSelect(preset.id)}
        >
          {tPlural('core', 'pageBuilder.rowLayout.columns', preset.spans.length)}
        </button>
      ))}
    </div>,
    portalRoot,
  );
}

function RowActionBarExtras({ rowId }: { rowId: string }): ReactElement {
  const dispatch = usePageBuilderPuck((s) => s.dispatch);
  const getItemById = usePageBuilderPuck((s) => s.getItemById);
  const getSelectorForId = usePageBuilderPuck((s) => s.getSelectorForId);
  const t = useTranslation('core');
  const [layoutOpen, setLayoutOpen] = useState(false);
  const layoutAnchorRef = useRef<HTMLSpanElement>(null);

  const applyRow = (mutate: (props: RowProps) => RowProps): void => {
    const item = getItemById(rowId);
    const selector = getSelectorForId(rowId);
    if (!item || item.type !== 'cms.Row' || !selector) return;
    const nextProps = mutate(item.props as RowProps);
    dispatch({
      type: 'replace',
      destinationZone: selector.zone,
      destinationIndex: selector.index,
      data: { type: 'cms.Row', props: { ...nextProps, id: rowId } },
      recordHistory: true,
    });
    setLayoutOpen(false);
  };

  return (
    <>
      <span ref={layoutAnchorRef} className="pb-row-action-bar__layout-anchor">
        <QuickTooltip text={t('pageBuilder.rowActions.layout')}>
          <ActionBar.Action
            label={t('pageBuilder.rowActions.layout')}
            onClick={(): void => setLayoutOpen((open) => !open)}
          >
            <LayoutGrid size={16} />
          </ActionBar.Action>
        </QuickTooltip>
      </span>
      {layoutOpen ? (
        <RowLayoutFlyout
          anchorRef={layoutAnchorRef}
          onClose={(): void => setLayoutOpen(false)}
          onSelect={(presetId): void => applyRow((props) => applyRowLayoutPreset(props, presetId))}
        />
      ) : null}
      <QuickTooltip text={t('pageBuilder.rowActions.addColumnFit')}>
        <ActionBar.Action label={t('pageBuilder.rowActions.addColumnFit')} onClick={(): void => applyRow(addColumnFitRow)}>
          <Plus size={16} />
        </ActionBar.Action>
      </QuickTooltip>
      <QuickTooltip text={t('pageBuilder.rowActions.addColumnFull')}>
        <ActionBar.Action
          label={t('pageBuilder.rowActions.addColumnFull')}
          onClick={(): void => applyRow(addColumnFullWidth)}
        >
          <Columns2 size={16} />
        </ActionBar.Action>
      </QuickTooltip>
    </>
  );
}

/** Puck action bar — default duplicate/delete plus Row layout controls when a Row is active. */
export function PageBuilderActionBar({
  label,
  children,
  parentAction,
  readOnly = false,
}: {
  label?: string;
  children: ReactNode;
  parentAction: ReactNode;
  /**
   * Issue #3238 — a read-only editor. The row actions and a slider's add and remove change the
   * canvas with Puck's own `dispatch`, which its read-only permissions do not reach, so none is
   * offered; navigation that changes nothing stays.
   */
  readOnly?: boolean;
}): ReactElement {
  const target = useActionBarTarget();
  const selectedItem = usePageBuilderPuck((s) => s.selectedItem);
  /** The bar is a row's when it carries the row block's name, in whatever language that is. */
  const rowLabel = usePageBuilderPuck((s) => s.config.components['cms.Row']?.label);
  const selectedRowId =
    selectedItem?.type === 'cms.Row' && typeof selectedItem.props.id === 'string'
      ? selectedItem.props.id
      : null;
  const rowId =
    label !== undefined && label === rowLabel
      ? (target?.type === 'cms.Row' ? target.id : selectedRowId)
      : null;
  const showRowExtras = !readOnly && Boolean(rowId);

  const getSelectorForId = usePageBuilderPuck((s) => s.getSelectorForId);
  const getItemById = usePageBuilderPuck((s) => s.getItemById);

  const resolveCarouselId = (type: string, id: string | null | undefined): string | null => {
    const item = safeGetPuckItem(getItemById, id);
    return isPuckItemType(item, type) ? id! : null;
  };

  const contentSliderId = ((): string | null => {
    if (target?.type === 'cms.ContentSlider') return resolveCarouselId('cms.ContentSlider', target.id);
    if (selectedItem?.type === 'cms.ContentSlider' && typeof selectedItem.props.id === 'string') {
      return resolveCarouselId('cms.ContentSlider', selectedItem.props.id);
    }
    const selectedId = selectedItem?.props.id;
    if (typeof selectedId !== 'string') return null;
    const nestedSliderId = resolveContentSliderIdForItem(selectedId, getSelectorForId, getItemById);
    return nestedSliderId ? resolveCarouselId('cms.ContentSlider', nestedSliderId) : null;
  })();

  // Feature 199 (US2): the tab switcher, on the tabs block and on any block inside one of its panels.
  const getParentById = usePageBuilderPuck((s) => s.getParentById);
  const tabsId = ((): string | null => {
    if (target?.type === 'cms.Tabs') return resolveCarouselId('cms.Tabs', target.id);
    const selectedId = selectedItem?.props.id;
    if (typeof selectedId !== 'string') return null;
    if (selectedItem?.type === 'cms.Tabs') return resolveCarouselId('cms.Tabs', selectedId);
    try {
      return resolveTabsPanelForItem(selectedId, (id) => getParentById(id))?.tabsId ?? null;
    } catch {
      return null;
    }
  })();

  const productSliderId =
    target?.type === 'catalog.ProductSlider'
      ? resolveCarouselId('catalog.ProductSlider', target.id)
      : selectedItem?.type === 'catalog.ProductSlider' && typeof selectedItem.props.id === 'string'
        ? resolveCarouselId('catalog.ProductSlider', selectedItem.props.id)
        : null;

  return (
    <ActionBar>
      <ActionBar.Group>
        {wrapQuickTooltip(parentAction, 'parent')}
        {label ? <ActionBar.Label label={label} /> : null}
        {showRowExtras ? <RowActionBarExtras rowId={rowId!} /> : null}
      </ActionBar.Group>
      {contentSliderId || productSliderId || tabsId ? (
        <ActionBar.Group>
          {tabsId ? <TabsActionBarExtras tabsId={tabsId} /> : null}
          {contentSliderId ? <ContentSliderActionBarExtras sliderId={contentSliderId} readOnly={readOnly} /> : null}
          {productSliderId ? (
            <SliderPreviewActionBarExtras carouselId={productSliderId} type="catalog.ProductSlider" />
          ) : null}
        </ActionBar.Group>
      ) : null}
      <ActionBar.Group>
        {Children.map(children, (child, index) => wrapQuickTooltip(child, `action-${index}`))}
      </ActionBar.Group>
    </ActionBar>
  );
}

export type { RowLayoutPresetId };
