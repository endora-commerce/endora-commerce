'use client';

import type { ReactElement, ReactNode } from 'react';
import type { Plugin } from '@puckeditor/core';
import { FieldsTabPanel } from './fields-tab-panel.js';
import { PageBuilderComponentOverlay } from './page-builder-component-overlay.js';
import { PageBuilderOutline } from './page-builder-outline.js';
import { PreviewViewportBridge } from './preview-viewport-bridge.js';
import { usePageBuilderPuck } from './use-page-builder-puck.js';
import { renderResponsiveNumberField, renderResponsiveSelectField } from '../fields/responsive-field-types.js';

/** Stable references — recreating these remounts Puck fields and drops input focus. */
const STABLE_FIELD_TYPES = {
  number: (props: Parameters<typeof renderResponsiveNumberField>[0]) => renderResponsiveNumberField(props),
  select: (props: Parameters<typeof renderResponsiveSelectField>[0]) => renderResponsiveSelectField(props),
} as NonNullable<NonNullable<Plugin['overrides']>['fieldTypes']>;

const STABLE_FIELDS_OVERRIDE = ({
  children,
  isLoading,
}: {
  children: ReactNode;
  isLoading: boolean;
  itemSelector?: unknown;
}): ReactElement => <FieldsTabPanel isLoading={isLoading}>{children}</FieldsTabPanel>;

const STABLE_OUTLINE_OVERRIDE = ({ children }: { children: ReactNode }): ReactElement => (
  <PageBuilderOutline>{children}</PageBuilderOutline>
);

interface ComponentOverlayProps {
  children: ReactNode;
  hover: boolean;
  isSelected: boolean;
  componentId: string;
  componentType: string;
}

/** The badge names the block as the palette does, in the admin's language. */
function LabelledComponentOverlay(props: ComponentOverlayProps): ReactElement {
  const label = usePageBuilderPuck((s) => s.config.components[props.componentType]?.label);
  return <PageBuilderComponentOverlay {...props} label={label} />;
}

const STABLE_COMPONENT_OVERLAY_OVERRIDE = (props: ComponentOverlayProps): ReactElement => <LabelledComponentOverlay {...props} />;

const STABLE_PUCK_OVERRIDE = ({ children }: { children: ReactNode }): ReactElement => (
  <PreviewViewportBridge>{children}</PreviewViewportBridge>
);

/**
 * Puck plugin: tabbed fields panel, responsive field types, viewport-aware preview, outline labels.
 */
export function createPageBuilderEditorPlugin(): Plugin {
  return {
    overrides: {
      puck: STABLE_PUCK_OVERRIDE,
      fields: STABLE_FIELDS_OVERRIDE,
      outline: STABLE_OUTLINE_OVERRIDE,
      componentOverlay: STABLE_COMPONENT_OVERLAY_OVERRIDE,
      fieldTypes: STABLE_FIELD_TYPES,
    },
  };
}
