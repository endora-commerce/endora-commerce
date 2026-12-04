---
'@endora-commerce/mod-cms': patch
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-blog': patch
'@endora-commerce/mod-newsletter': patch
---

The page builder's action bar gains a tab switcher (`TabsActionBarExtras`) on a `cms.Tabs` block and on any block inside one of its panels. **Previous tab** and **Next tab**, with the tab's number and name translated in the cms bundle (`pageBuilder.tabs.*`), change only the editor's preview, and a switch made from a block inside a panel selects the tabs block. `PuckDispatchBridgeSlot` mounts `EditorTabsPreviewSync`, so selecting a block in a hidden panel opens its tab. The carousels' new **Scroll by** and `newsletter.Signup`'s new label, topic, consent and footnote text options and its **Email field style** are translated in English and Polish. All of this is documented in the CMS and newsletter module guides, with their Polish pages.
