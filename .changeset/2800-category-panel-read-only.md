---
"@endora-commerce/mod-catalog": patch
---

The admin category screen is read-only without `catalog:write` (#2800). The panel shows every field, including the main image, with nothing to change and no Save, and the actions to create, (de)activate and delete a category are not offered. Before, only the URL key and its section were read-only, and the server refused the rest. A panel contributed to `category.editor.after` keeps its own permission: Save appears once it has a change to write.
