import { legacySideBarPlugin, type DndConfig, type Plugin, type UiState, type Viewports } from '@puckeditor/core';

/**
 * The editor layout every builder host (CMS pages, e-mail templates, invoice
 * templates) was designed and tested against, pinned across the move from
 * `@measured/puck` 0.20 to `@puckeditor/core` 0.23.
 *
 * None of the three changes below touches stored data; each reshapes the editor
 * chrome by changing a default, so the host has to opt back out explicitly:
 *
 *   * **0.21 Plugin Rail.** The left side bar became an icon rail with one panel
 *     at a time. `legacySideBarPlugin` restores the stacked Components + Outline
 *     side bar, which the drawer search and the custom outline are laid out for.
 *   * **0.21 full-width viewport.** A fourth default viewport, `100%`, was added
 *     and becomes the initial one. The CMS host passes its own breakpoints; the
 *     e-mail and invoice hosts relied on the defaults, so they pin the 0.20 set.
 *   * **0.23 drag-and-drop.** The default `auto` behaviour shows an insertion
 *     line for inserts and cross-slot moves; `fluid` is the 0.20 behaviour, the
 *     one the `[data-dnd-placeholder]` styling in the admin theme assumes.
 */
export const PUCK_LEGACY_VIEWPORTS: Viewports = [
  { width: 360, height: 'auto', icon: 'Smartphone', label: 'Small' },
  { width: 768, height: 'auto', icon: 'Tablet', label: 'Medium' },
  { width: 1280, height: 'auto', icon: 'Monitor', label: 'Large' },
];

/**
 * The widths of the e-mail builder. An e-mail is 600 pixels wide, so the middle
 * one holds it with a narrow margin, and the canvas opens at that width: Puck
 * would open it at the width of the window, scaled down until nothing in it can
 * be read (issue #3179).
 */
const EMAIL_WIDTH_VIEWPORT = { width: 640, height: 'auto', icon: 'Tablet', label: 'Medium' } as const;
export const EMAIL_VIEWPORTS: Viewports = [PUCK_LEGACY_VIEWPORTS[0]!, EMAIL_WIDTH_VIEWPORT, PUCK_LEGACY_VIEWPORTS[2]!];
export const EMAIL_INITIAL_UI: Partial<UiState> = {
  viewports: { current: { width: EMAIL_WIDTH_VIEWPORT.width, height: EMAIL_WIDTH_VIEWPORT.height }, controlsVisible: true, options: [] },
};

export const PUCK_LEGACY_DND: DndConfig = { behavior: 'fluid' };

/** One instance per label for the process — a new plugin object per render remounts the side bar. */
const SIDE_BARS = new Map<string | undefined, Plugin>();

function sideBar(label: string | undefined): Plugin {
  const known = SIDE_BARS.get(label);
  if (known) return known;
  const created: Plugin = { ...legacySideBarPlugin(), ...(label === undefined ? {} : { label }) };
  SIDE_BARS.set(label, created);
  return created;
}

/** The host's plugins behind the 0.20 side bar; without a `label` Puck shows the plugin's own name. */
export function withPuckLegacySideBar(plugins: readonly Plugin[], label?: string): Plugin[] {
  return [sideBar(label), ...plugins];
}
