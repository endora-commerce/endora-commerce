# Data Model: Quote line editing for the sales representative's offer

**Feature**: `specs/208-quote-line-editing/` | **Date**: 2026-12-10. R-n = [research.md](./research.md).
`QR/` = `packages/modules/quote_requests/src/`, `CAT/` = `packages/modules/catalog/src/`,
`DT/` = `packages/modules/document_templates/src/`, `CT/` = `packages/contracts/src/`.

Migrations are **scaffolded, never numbered**:
1. `pnpm --filter backend run migration:new -- --module <id> --name <slug>`;
2. add the class to the module's `migrations/index.ts` barrel;
3. `pnpm --filter backend run composer:generate`;
4. commit `backend/src/db/migrations-registry.generated.ts` (`specs/conventions/module-migrations.md`).

Each module writes only its own tables. No new cross-module foreign key, so no `dependencies` change.

---

## 1. `quote_requests`

### 1.1 Altered table `quote_request_items` — the representative's description (R-1)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `line_description` | text | yes | `null` | `check ("line_description" is null or char_length("line_description") <= 2000)` — constraint `quote_request_items_line_description_length` |

- Entity `QuoteRequestItem` (`QR/backend/entities/quote-request-item.entity.ts`) gains
  `@Property({ type: 'text', nullable: true }) lineDescription?: string | null` (in `OptionalProps`).
- No backfill, no index (it is never filtered on).
- Written only by `quote_request.modify` and `quote_request.create_on_behalf`. Carried, never written,
  by `patchDraft`. Not copied by `resubmit` or to baskets or orders.

### 1.2 New table `quote_request_separators` (R-2, R-3)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | uuid | no | — | PK `quote_request_separators_pkey` |
| `quote_request_id` | uuid | no | — | FK `quote_request_separators_quote_request_fk` → `quote_requests(id)` **on delete cascade** |
| `group_id` | uuid | yes | `null` | FK `quote_request_separators_group_fk` → `quote_request_item_groups(id)` **on delete set null**; `null` = ungrouped |
| `line_index` | integer | no | `0` | the separator sits before the `line_index`-th product line of its section; `= k` means after the last; `check (line_index >= 0)` |
| `ordinal` | integer | no | `0` | order among separators of the same `(group, line_index)`; `check (ordinal >= 0)` |
| `title` | varchar(120) | no | — | `check (char_length(btrim(title)) between 1 and 120)`; stored trimmed, plain text, not translated |
| `created_at` | timestamptz | no | — | |
| `updated_at` | timestamptz | no | — | |

Indexes: `quote_request_separators_quote_request_id_index (quote_request_id)`,
`quote_request_separators_group_id_index (group_id)`, which serves the `set null` cascade.

Entity `QR/backend/entities/quote-request-separator.entity.ts`:

```ts
@TransitivelyScoped('QuoteRequest', 'quoteRequestId')
@Entity({ tableName: 'quote_request_separators' })
export class QuoteRequestSeparator {
  [OptionalProps]?: 'id' | 'groupId' | 'lineIndex' | 'ordinal' | 'createdAt' | 'updatedAt';
  @PrimaryKey({ type: 'uuid' }) id: string = randomUUID();
  @Property({ type: 'uuid' }) @Index() quoteRequestId!: string;
  @Property({ type: 'uuid', nullable: true }) groupId: string | null = null;
  @Property({ type: 'integer' }) lineIndex = 0;
  @Property({ type: 'integer' }) ordinal = 0;
  @Property({ type: 'string', length: 120 }) title!: string;
  @Property({ type: 'datetime', onCreate: () => new Date() }) createdAt: Date = new Date();
  @Property({ type: 'datetime', onUpdate: () => new Date() }) updatedAt: Date = new Date();
}
```

Register it in the module's entity list and the generated entity registry (`composer:generate`).

**Invariants** (service-enforced, proven by unit tests of `planSeparators`):
- **I-S1** `group_id`, when set, names a group of the same quote.
- **I-S2** `0 ≤ line_index ≤ k`, where `k` is the number of product lines in the separator's section;
  `ordinal` values are `0…m-1` per `(group, line_index)`, rewritten as a set on every write.
- **I-S3** At most `QUOTE_SEPARATORS_MAX = 100` separators per quote (new constant in `CT/line-groups.ts`).
- **I-S4** A separator never changes any product line's `position`, `group_id`, count, total or price.
- **I-S5** Separators change only in *Created from admin* and *Pending*, through `modify` and
  `create_on_behalf` (explicit) or `patchDraft` (re-anchor only), inside the existing row lock.

### 1.3 Altered table `quote_request_revisions` (R-4)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `separators_snapshot` | jsonb | yes | `null` | `[{ id, title, groupId, lineIndex, ordinal }]` as stored at the revision; `null` = recorded before 208 = none |

- `QuoteRequestRevisionLine` (jsonb `items_snapshot`, no migration) gains optional
  `lineDescription?: string | null`. An absent key reads as `null`.

### 1.4 One migration for 1.1–1.3

`migration:new -- --module quote_requests --name quote_line_description_and_separators`:

```sql
alter table "quote_request_items" add column "line_description" text null;
alter table "quote_request_items" add constraint "quote_request_items_line_description_length"
  check ("line_description" is null or char_length("line_description") <= 2000);
create table "quote_request_separators" (
  "id" uuid not null,
  "quote_request_id" uuid not null,
  "group_id" uuid null,
  "line_index" int not null default 0,
  "ordinal" int not null default 0,
  "title" varchar(120) not null,
  "created_at" timestamptz not null,
  "updated_at" timestamptz not null,
  constraint "quote_request_separators_pkey" primary key ("id"),
  constraint "quote_request_separators_quote_request_fk"
    foreign key ("quote_request_id") references "quote_requests" ("id") on delete cascade,
  constraint "quote_request_separators_group_fk"
    foreign key ("group_id") references "quote_request_item_groups" ("id") on delete set null,
  constraint "quote_request_separators_line_index_check" check ("line_index" >= 0),
  constraint "quote_request_separators_ordinal_check" check ("ordinal" >= 0),
  constraint "quote_request_separators_title_check" check (char_length(btrim("title")) between 1 and 120)
);
create index "quote_request_separators_quote_request_id_index" on "quote_request_separators" ("quote_request_id");
create index "quote_request_separators_group_id_index" on "quote_request_separators" ("group_id");
alter table "quote_request_revisions" add column "separators_snapshot" jsonb null;
```

`down()` drops, in reverse: the revisions column, both indexes, the table, the constraint and the column.

### 1.5 Settings (no table; settings manifest) — R-6

| Code | valueType | Default | Read |
| --- | --- | --- | --- |
| `quote_requests.line_attribute_columns` | `string_list` | `[]` | global `setting()`; unknown keys dropped; order kept |
| `quote_requests.kind_attribute` | `string` | `''` | global `setting()`; `''`, unknown or not `select` ⇒ no summary |

Both get `settingLabels.<code>.name` / `.description` in `QR/i18n/{en,pl}.json`, each description at
most 120 characters (`check:text-budget`).

### 1.6 Audit state (no table) — `specs/conventions/audit-state.md`

`QUOTE_REQUEST_AUDIT_KEYS` (`QR/backend/services/quote-request-audit-state.ts` L26) gains
`separatorCount` (count) and `lineDescriptionCount` (count of lines with a description). Both are list 1.
`quote_request.modify` puts them in `before` and `after`, and `quote_request.create_on_behalf` in `after`.
Titles and descriptions never enter audit state; history reads them from revision snapshots (§1.3).

---

## 2. `catalog`

### 2.1 Altered constraint on `product_links` — the `accessory` kind (R-5)

`migration:new -- --module catalog --name product_link_accessory_kind`:

```sql
alter table "product_links" drop constraint "chk_product_links_kind";
alter table "product_links" add constraint "chk_product_links_kind"
  check ("kind" in ('related', 'up_sell', 'cross_sell', 'accessory'));
```

`down()` deletes `accessory` rows first, then restores the three-value check. This is stated in the file:
down loses accessory links by design.

- Entity `CAT/backend/entities/product-link.entity.ts`: `export type StoredProductLinkKind =
  ProductLinkKind | 'accessory'`; `kind: StoredProductLinkKind`; the doc comment gains
  "accessory — admin-only, drives quote suggestions; never on a storefront read". Correct its stale
  "cross_sell → cart" sentence while there: the cart strip reads `up_sell`.
- Unique `(source, target, kind)` is unchanged, so a product may be both cross-sell and accessory of
  the same source (FR-033 independence).

### 2.2 New index on `products` — picker attribute filter (R-8)

`migration:new -- --module catalog --name products_attribute_values_gin`:

```sql
create index if not exists "products_attribute_values_gin"
  on "products" using gin ("attribute_values" jsonb_path_ops);
```

`down()` drops it. The column is `jsonb` (measured: `jsonb_set` on it in
`20261030T113855_catalog_scope_model_texts.ts`). It is a plain build inside the migrate transaction, so
it locks `products` writes for its duration; the changeset carries that upgrade note.

---

## 3. `document_templates`

### 3.1 Data rewrite of stored quote templates (R-12)

`migration:new -- --module document_templates --name quote_line_description_detail`. It has no schema
change. It rewrites `document_templates.content` for `document_type = 'quote_requests.quote_request'`
as R-12 states, bumps `version` on changed rows, and has a no-op `down()`.

### 3.2 Contract addition (no table)

`CT/document-templates.ts`:

```ts
export const documentItemDividerSchema = z.object({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(200),
  /** The section the divider belongs to; `DOCUMENT_UNGROUPED_SECTION_KEY` when ungrouped. */
  sectionKey: z.string().min(1),
  /** Index into the collection's items; `items.length` = after the last item. */
  beforeItemIndex: z.number().int().nonnegative(),
});
export type DocumentItemDivider = z.infer<typeof documentItemDividerSchema>;
```

The collection registration (`DT/backend/registry/document-type-registry.ts`) gains optional
`dividers?: (data) => DocumentItemDivider[]` and optional `sampleDividers` for the editor.

---

## 4. Transient shapes (not stored)

- **Picker selection**: `Map<productId, { item: ProductBrowserItem; quantity: string }>`, insertion-ordered;
  lives only in the dialog (R-9).
- **Line catalogue entry** (`contracts/quote-line-api.md` §3): `{ exists, sku, thumbnailUrl, values:
  Record<attributeKey, string | null>, kindValue }`, per `productId:variantId|-`.
- **Accessory suggestion**: `{ product, suggestedBy[] }` (R-10).

---

## 5. Entity relationships

```text
quote_requests 1 ── * quote_request_items (line_description new)
quote_requests 1 ── * quote_request_item_groups 1 ── * quote_request_items (group_id, set null)
quote_requests 1 ── * quote_request_separators (new) * ── 0..1 quote_request_item_groups (set null)
quote_requests 1 ── * quote_request_revisions (separators_snapshot new; items_snapshot lines gain lineDescription)
products 1 ── * product_links (kind ∪ 'accessory') * ── 1 products
```
