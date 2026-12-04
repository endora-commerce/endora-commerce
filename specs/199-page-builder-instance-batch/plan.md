# Implementation Plan: Carousel scroll step, sign-up form look, tab editing and columns in tabs

**Branch**: `feat/199-page-builder-instance-batch` | **Spec**: [spec.md](spec.md)

## Summary

There are four independent changes, in one merge request, in this order.

1. **Column permissions** (`cms-components/src/components/Column.tsx`). `resolvePermissions`
   reads the `parent` Puck 0.23 passes from `appState.indexes.nodes`. Its fallback walk now
   descends into objects inside arrays, which is where `items[].panel` slots live.
2. **Tabs editor preview**:
   - **State** (`page-builder-core/src/editor/editor-tabs-preview.ts`, new subpath
     `editor/tabs-preview`). Pure helpers over `appState.ui.tabsPreview`, the
     `useEditorTabsPreview` hook, and `EditorTabsPreviewSync`, mounted beside
     `EditorCarouselPreviewBridge` in `PuckDispatchBridgeSlot`.
   - **Action bar.** `TabsActionBarExtras` in `mod-cms` is wired in `PageBuilderActionBar`.
   - **Canvas.** `cms.Tabs` takes `editorTab` in its editing render only.
3. **Scroll by**:
   - **Field.** `CAROUSEL_TRACK_FIELDS.scrollBy`, a responsive select, passed through
     `carouselShellOptions`.
   - **Shell.** `CarouselShell` resolves the value for the current viewport with
     `matchMedia` (768 / 1024, the stylesheet's breakpoints) at each measure, and
     `measureTrack(track, bySlide)` uses one stride as the page step.
   - **Editor.** The editor's page preview is unchanged.
4. **Sign-up look**:
   - **Sizes and weights.** `textStyleAttrs` sets them on the label elements, the legend, the
     topic labels, the consent labels and the footnote.
   - **Classes.** The root gets `--notes-italic` and `--field-outline`; the stylesheet adds two
     rules.

## Constitution Check

- **I. Modular architecture.** Block code stays in `cms-components`, the editor state in
  `page-builder-core`, the admin bar in `mod-cms`, and labels in each owning module's bundle.
- **III. TDD.** A failing test came first for each story (see tasks).
- **IV. Dependencies.** No new dependency.
- **IX. UI reuse.** `ActionBar`, `QuickTooltip`, `textStyleAttrs`, and the existing field
  factories.
- **XIII. Command Bus.** No write path changes: editor-only ui state, and block props saved as
  before.

## Complexity Tracking

None.
