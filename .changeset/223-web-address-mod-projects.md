---
"@endora-commerce/mod-projects": minor
---

On a project's Overview, somebody who may only read the project sees the value of a custom field marked as a web address as a link that opens in a new tab, drawn by the admin kit's `WebAddressLink` (`specs/223-project-value-and-parties/`). A value that is not an address stays plain text. Editors get the link from the kit's custom-field panel. Needs the `@endora-commerce/admin-kit` release that publishes `WebAddressLink`.

A project merge no longer defaults a custom field to the merged-away value when the value service would refuse it — a value that is not an address, in a field marked as a web address. The survivor's value stays by default, the difference is still listed in the preview, and the preview, the start and the finalize hold the same defaults.
