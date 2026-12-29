---
"@endora-commerce/admin-kit": minor
---

`EditorSection` can fold: under `EditorSectionCollapseProvider` the outermost sections show their heading and open on it. A folded section stays mounted, says "Unsaved changes" while a save participant (`useSaveParticipant`) or an `EditorSectionWork` inside it reports unsaved work, opens by itself on refused work, and `revealEditorSections(element)` opens the folded sections around a control before it is focused.
