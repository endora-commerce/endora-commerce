---
title: Writing categories from server code
---

# Writing categories from server code

Another module, an overlay module or an integration worker (a PIM or ERP
connector) writes a category through **`catalogCategoryCommandPort`**, the
Category aggregate's write port, declared as `CatalogCategoryCommandPort` in
`@endora-commerce/contracts`. It never writes the `categories` table itself.
Resolve it per use with
`lazyPort<CatalogCategoryCommandPort>(ctx, 'catalogCategoryCommandPort')`, with
`catalog` in the calling module's manifest `dependencies`.

| Method | Audit action | What the admin does the same way |
| --- | --- | --- |
| `create(input, options?)` | `category.create` | `POST /api/v1/admin/catalog/categories` |
| `update(id, input, options?)` | `category.update` | `PATCH /api/v1/admin/catalog/categories/:id` |
| `move(id, { parentId, position? }, options?)` | `category.update` | the same `PATCH`, with the parent and the sort order |
| `delete(id, options?)` | `category.delete` | `DELETE /api/v1/admin/catalog/categories/:id` |
| `setCustomFieldValues(id, merge, options?)` | `category.update` | the same `PATCH`, with custom-field values only |
| `setInventoryThresholds(id, { high?, medium?, low? }, options?)` | `category.inventory_thresholds.set` | the category rows of `PATCH /api/v1/admin/inventory/thresholds` |
| `setUrlKeys(id, writes, options?)` | `category.url_keys.set` | the `channelUrlKeys` of the same `PATCH`, as an integration: a taken key is reported, not refused |

To read categories — the tree, one category, its ancestors — use
`catalogCategoryReadPort`.

## One write path

Each method runs the same Command the admin endpoint runs, built by the same
code, so the two cannot write differently: one audit entry with the same state,
and the same event. When a category is updated or moved, or its custom-field
values change, the storefront's category navigation is refreshed and the
products in the category's subtree are re-indexed for search, exactly as after
an edit in the admin. A created category joins the default sales channel when
it belongs to none, as from the admin.

Inputs are the endpoints' request bodies and are checked with the same rules;
refusals are the endpoints' errors with their codes:

- `422 VALIDATION_FAILED` — an input outside the endpoint's rules, for example
  a slug that is not lower-case words joined by hyphens;
- `404 NOT_FOUND` — an unknown or deleted category or parent;
- `409 CATEGORY_SLUG_TAKEN` — the slug is already another live category's URL
  key. Since feature 214 a category's slug — its Global URL key — is unique
  across the **whole tree**, not only under one parent, so a slug that another
  parent's child already uses is refused where it used to be accepted. Channel
  and Channel × language keys are written with `setUrlKeys`; see *URL keys and
  redirects*;
- `409 CATEGORY_MOVE_CYCLE` — the new parent is the category itself or one of
  its descendants;
- `409 CATEGORY_TREE_BUSY` — the write waited 30 seconds for a categories file,
  a move or another write of the same category to finish;
- `409 CATEGORY_HAS_CHILDREN` — `delete` of a category that still has
  subcategories;
- `422 CUSTOM_FIELD_VALUE_INVALID` — a custom-field value that the field's
  definition refuses, on `create` and `update`.

## Who wrote it

The actor is the ambient one, never a parameter: an administrator inside an
admin request, or under `withSystemScopeActingFor`; the **system** actor under
`withSystemScope` in a worker, which records no administrator. With no tenant
context at all the write is refused before anything is stored. The port checks
no permission — the caller is the gate — so never resolve it for a
customer-facing route.

## Options

The last parameter of every method:

- `source` — a lower-case code naming the integration (`pim`, `pim.categories`,
  at most 64 characters), recorded as the audit entry's own `callerSource` beside the
  actor. It is what tells two integrations apart when both write as the system.
  Any other value is refused with `422 VALIDATION_FAILED` before anything is
  read or written.
- `expectedVersion` — ignored: a category has no version. A value that is not
  a non-negative integer is still refused with `422 VALIDATION_FAILED` before
  anything is read or written, as on `catalogProductCommandPort`.
- `extensions` — input for command hooks. No category action accepts hooks
  yet, so any key is refused with `422 COMMAND_EXTENSION_UNCLAIMED` before
  anything is written.

## Moving, custom fields and thresholds

**Moving.** `move` sets the parent — `null` makes the category a root — and,
when you pass `position`, the sort order the tree is ordered by among its
siblings. It is the admin's edit of the same two fields, so it is recorded as
`category.update`.

Moves in the tree run one at a time: a move under a parent, from the port, the
admin or a category import, waits for one already in progress to finish, then
checks the tree as that one left it. So two moves at once, A under B and B
under A, cannot both succeed — the second is refused with
`409 CATEGORY_MOVE_CYCLE`. There is no limit on the depth of the tree.

The wait ends after 30 seconds. A move still waiting then, usually for a
categories file with a `parent_slug` column, is refused with
`409 CATEGORY_TREE_BUSY`, writes nothing, and can be sent again in a moment. A
categories file with that column still waiting for a move or for another such
file is refused as a whole with `409 CATEGORIES_IMPORT_IN_PROGRESS`.

Every other write of a category — `create`, `update`, `delete`, its content and
its inventory thresholds — also waits at most 30 seconds for each row that
another transaction holds, for example a categories file that changes the same
category. It is then refused with the same `409 CATEGORY_TREE_BUSY` and nothing
is written. A URL key write keeps its own, shorter wait and its own codes; see
*URL keys and redirects*.

A category import is held to the same rule over its whole file: its parent
links, applied together with the rest of the tree, must form no cycle. A file
in which two categories name each other as parent, a category names itself, or
a category goes under one of its own subcategories applies nothing, and each
row that closes a cycle is reported with `CATEGORY_MOVE_CYCLE`. The file is
judged by the tree it leaves, not the tree it starts from.

**Custom fields.** `setCustomFieldValues` loads the category, calls your
`merge` with a copy of its current values and stores what `merge` returns, in
one write. It does not check the values: call
`CustomFieldValuePort.validateAndMerge` inside `merge`, and an error it throws
reaches you unchanged with nothing written. It is recorded as
`category.update`, like the admin edit, so a command hook on that action sees
both. The audit entry names the custom fields whose value changed
(`changedCustomFields`), and no value.

In `update`, `customFieldValues` is a patch: a key you leave out — or pass
with the value `undefined` — is left as it is, and `null` clears the field.

**Inventory thresholds.** `setInventoryThresholds` sets the category's three
stock display-band thresholds. A key you leave out is left as it is, and
`null` clears the category's own value. Each value is an integer, or an
integer written as a string (`"5"`); any other key in the patch is ignored. A
non-integer is refused with `422 VALIDATION_FAILED`. A call that changes
nothing records nothing. The Inventory module's threshold screen writes the category rows
through this method, and its own `low_stock_threshold.update` entry records
only the global and per-product thresholds.

## URL keys {#url-keys}

`setUrlKeys(id, writes, options?)` writes a category's URL keys the way an
integration should: it never forces a key. Each write is
`{ channelId, languageCode, key }`:

- `channelId` `null` is the Global key (the category's slug), with
  `languageCode` `null`;
- a `channelId` with `languageCode` `null` is the Channel key, and with a
  language it is the Channel × language key;
- `key` `null` removes the category's own key at that scope, so the key above
  it applies there again. The Global key cannot be removed.

Keys are normalised (Unicode NFC, then lower case) and must be lower-case
words joined by hyphens, at most 160 characters. The answer is
`{ outcomes }`, one per write in the order given, each with the scope and the
normalised key:

- `{ written: true }` — the key is stored;
- `{ written: false, issue: { kind: "current", heldByCategoryId } }` — another
  live category already holds the key there, so it is not written; the call
  goes on with the other writes;
- `{ written: false, issue: { kind: "limit_reached" } }` — one call reserves at
  most 1 000 new keys; the writes beyond that are not made.

Every other refusal applies to the whole call, which then writes nothing:
`404 NOT_FOUND` for an unknown or deleted category, `422 SCOPE_INVALID` for a
channel that does not exist or a language it does not offer, and
`422 VALIDATION_FAILED` for a key outside the grammar or one scope named twice.
While a categories file of more than 64 keys is importing, a call that changes
a key waits for it for up to 30 seconds; after that it is refused with
`409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`, writes nothing, and can be sent
again once the import has finished. A call whose keys all equal the stored
ones does not wait. A call that waits more than 5 seconds for another save of
the same category, or of a key it writes, is refused with
`409 CATEGORY_URL_KEY_WRITE_CONTENDED`, writes nothing, and can be sent again
in a moment.

A call that changes a key is one `category.url_keys.set` entry, recording the
keys before and after and the keys that were not written; it announces
`category.url_keys.updated.v1`, and `category.updated.v1` too when the Global
key changed. A call that changes nothing records nothing. `update` with a new
`slug` also changes the Global key, but refuses a taken one with
`409 CATEGORY_SLUG_TAKEN` instead of reporting it.

To read the keys back, `catalogCategoryReadPort.effectiveUrlKeys(categoryIds,
channelId)` answers each category's effective key in every language of the
channel. The key model is described in *URL keys and redirects*.

## Not offered

The category's page content (its own screen), category import (the bulk
import), assigning products to a category (a product edit) and a category's
sales channels beyond the default one given on creation.
