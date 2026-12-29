'use client';

import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import { useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/**
 * How many times the canvas shrinks what is drawn in it: the editor scales the preview's frame to
 * fit, so a menu inside it has to be drawn that much larger to be read (#3198). 1 outside a frame.
 */
export function canvasUnscale(doc: Document): number {
  const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined;
  const shown = frame?.getBoundingClientRect().width ?? 0;
  const laidOut = frame?.offsetWidth ?? 0;
  return shown > 0 && laidOut > 0 ? laidOut / shown : 1;
}

/** The column-layout menu of a row, under its button on the canvas, at the size of the editor's own text. */
export function RowLayoutFlyout<PresetId extends string>({
  anchorRef,
  presets,
  onClose,
  onSelect,
}: {
  anchorRef: React.RefObject<HTMLElement | null>;
  presets: ReadonlyArray<{ readonly id: PresetId; readonly spans: readonly number[] }>;
  onClose: () => void;
  onSelect: (presetId: PresetId) => void;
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
      transform: `scale(${canvasUnscale(doc)})`,
      transformOrigin: 'top left',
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
      {presets.map((preset) => (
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
