---
'@endora-commerce/page-builder-core': minor
---

**The editor can preview any tab of a tabs block.** The new subpath `@endora-commerce/page-builder-core/editor/tabs-preview` and the `editor` barrel export:

- `useEditorTabsPreview` and `getEditorTabsPreviewFromUi` read the previewed tab, which is kept on Puck's `appState.ui.tabsPreview`, beside the carousels' preview pages, and never in the page's data;
- `editorTabsPreviewUi` builds the `setUi` payload;
- `editorShownTab` gives the tab a canvas shows, and `editorTabLabels` the tab names;
- `resolveTabsPanelForItem` finds the tabs block and panel holding a block at any depth, through `getParentById`;
- `tabsPreviewUiForSelection` and `EditorTabsPreviewSync`, mounted once inside `<Puck>`, open the tab of a block selected in a hidden panel.
