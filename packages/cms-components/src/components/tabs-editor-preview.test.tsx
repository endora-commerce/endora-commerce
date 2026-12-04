// @vitest-environment jsdom
import type { ComponentType } from 'react';
import { renderToString } from 'react-dom/server';
import type { Config } from '@puckeditor/core';
import { describe, expect, it, vi } from 'vitest';

// Puck's drag-and-drop layer observes element sizes when it is imported; jsdom has no ResizeObserver.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

const preview = vi.hoisted(() => ({ tab: undefined as number | undefined }));

// The editor's previewed tab lives on Puck's ui state; outside <Puck> the test sets it here.
vi.mock('@endora-commerce/page-builder-core/editor/tabs-preview', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useEditorTabsPreview: () => preview.tab,
}));

const { defaultPageBuilderConfig } = await import('../index.js');

/**
 * `specs/199-page-builder-instance-batch/` US2 — the editor canvas shows the
 * tab chosen in the action bar; with none chosen, "Tab shown at first"; the
 * published page always the latter.
 */

const config = defaultPageBuilderConfig as Config;
const Tabs = config.components['cms.Tabs']!;
const defaults = (Tabs.defaultProps ?? {}) as Record<string, unknown>;

const panel = (text: string) => () => <p>{text}</p>;

function html(editing: boolean): string {
  const Render = Tabs.render as ComponentType<Record<string, unknown>>;
  return renderToString(
    <Render
      {...defaults}
      id="tabs-1"
      defaultTab={0}
      items={[
        { label: 'Sprzedaż', panel: panel('Panel one') },
        { label: 'Serwis', panel: panel('Panel two') },
        { label: 'Eksport', panel: panel('Panel three') },
      ]}
      puck={{ isEditing: editing, renderDropZone: () => null, dragRef: null, metadata: {} }}
    />,
  );
}

function selectedLabel(markup: string): string | undefined {
  const host = document.createElement('div');
  host.innerHTML = markup;
  return host.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? undefined;
}

describe('cms.Tabs editor preview', () => {
  it('with no tab chosen, the canvas shows "Tab shown at first"', () => {
    preview.tab = undefined;
    expect(selectedLabel(html(true))).toBe('Sprzedaż');
  });

  it('the canvas shows the tab chosen in the action bar', () => {
    preview.tab = 2;
    expect(selectedLabel(html(true))).toBe('Eksport');
  });

  it('a choice past the last tab shows the last one', () => {
    preview.tab = 9;
    expect(selectedLabel(html(true))).toBe('Eksport');
  });

  it('the published page ignores the editor choice', () => {
    preview.tab = 1;
    expect(selectedLabel(html(false))).toBe('Sprzedaż');
  });
});
