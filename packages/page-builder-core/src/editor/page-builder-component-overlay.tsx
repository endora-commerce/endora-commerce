'use client';

import type { ReactElement, ReactNode } from 'react';

function humanizeComponentType(type: string): string {
  return type.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/**
 * Puck component overlay — shows a small type badge on hover/selection so
 * adjacent blocks are easier to distinguish while dragging.
 */
export function PageBuilderComponentOverlay({
  children,
  hover,
  isSelected,
  componentType,
  label,
}: {
  children: ReactNode;
  hover: boolean;
  isSelected: boolean;
  componentId: string;
  componentType: string;
  /** The block's name as the palette shows it; without it the badge spells the type. */
  label?: string | undefined;
}): ReactElement {
  const showLabel = hover || isSelected;

  return (
    <div className="pb-component-overlay">
      {children}
      {showLabel ? (
        <span className="pb-component-overlay__label">{label ?? humanizeComponentType(componentType)}</span>
      ) : null}
    </div>
  );
}
