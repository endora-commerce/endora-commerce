import { describe, expect, it, vi } from 'vitest';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('./use-page-builder-puck.js', () => ({
  usePageBuilderPuck: (selector: (state: unknown) => unknown) =>
    selector({ config: { components: { 'cms.Row': { label: 'Wiersz' } } } }),
}));

const { createPageBuilderEditorPlugin } = await import('./page-builder-plugin.js');

/** Issue #3135 — the page builder draws this badge over the action bar's own; it spelled the type. */
describe("the plugin's badge on a selected block", () => {
  const badge = (componentType: string): string =>
    renderToStaticMarkup(
      createElement(createPageBuilderEditorPlugin().overrides!.componentOverlay as ComponentType<Record<string, unknown>>, {
        hover: false,
        isSelected: true,
        componentId: 'x',
        componentType,
      }),
    );

  it('names the block as the palette does', () => {
    expect(badge('cms.Row')).toContain('>Wiersz<');
    expect(badge('cms.Row')).not.toContain('cms.Row');
  });

  it('spells the type of a block without a label', () => {
    expect(badge('LatestPosts')).toContain('>Latest Posts<');
  });
});
