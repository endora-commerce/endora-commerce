# Contract: product editor adoption (FR-120 – FR-127, R-23)

## §1 `PRODUCT_FIELD_SET` keys (fixed now; `packages/contracts/src/product-form.ts`)

| Key | Type | Required | Section (form `product.edit`) | Existing zone `fieldPath` |
| --- | --- | --- | --- | --- |
| `type` | enum | yes | identity | — |
| `attributeSetId` | reference | no (create defaults it) | identity | — |
| `name` | string | yes | content | `name` |
| `urlKey` | string, `maxLength` 160 | no | content | — |
| `description` | string | no | content | `description` |
| `status` | enum | no (create defaults it) | availability | — |
| `audience` | composite | no | availability | — |
| `window` | composite | no | availability | — |
| `categories` | reference[] | no | categories | `categories` |
| `gallery` | composite | no | media | `gallery` |
| `attachments` | composite | no | media | `attachments` |
| `attributeValues.*` | family, declared `string` with `maxLength` 4000 (D-300.38) | no | attributes | `attributeValues.<key>` |

The key is not the editor's internal `EditorField` `fieldPath` (`product:categoryIds`,
`product:attributeSetId`). `catalog` keeps a module-local map from key to `fieldPath`. Each zone
mount passes its existing `fieldPath` string, which is the key wherever the zone already had one.
WP-P1 confirmed the bounds against the write contracts (D-300.38). Every field accepts presentation
kinds only in WP-P1. A field widens in the section work package that adopts it, together with the
registration of its remaining writers (D-300.35). The family's member type is its attribute
definition's, which is data. The declaration states the text member's type and cap. On a member,
length bounds and `pattern` bind string values (each language's value of a language-scoped member,
which every projection returns as one flat array of its non-empty values), `options` binds string
and number values, and `min`/`max` are not admitted, because the declared type is `string`. The
family accepts `label`, `help`, `position` and, from WP-P7b, `validation` on a member only: a
member may be required by its attribute definition, so it is never hidden or made read-only
(D-300.38), and `validation` on the family's own key is refused (D-300.89). `product.create` and `product.duplicate` write `urlKey`, the slug they
derive (D-300.35).

## §2 Invariants each catalog merge request must keep

| # | Invariant | Test |
| --- | --- | --- |
| P-1 | The accessible structure with no override equals the pre-adoption snapshot at global, channel and locale scope | `ProductEditor.adoption-snapshot.test.tsx` (recorded in WP-P1) |
| P-2 | The `product.editor.field.after` mount counts stay at `DetailsTab` 3, `ProductEditor` 2 and `ProductAttributesTab` 1 (plus one per attribute row), with the same props | the existing `batch-fifteen-surfaces.module-owned-surface.test.tsx`, unedited |
| P-3 | The four PIM admin layers typecheck and build | `scripts/check-paid-admin-layers.sh` (read-only and in no CI job; it skips with exit 0 and a notice when the commercial modules' checkout is absent, and the MR description records the run; `specs/conventions/check-estate.md`, D-300.39) |
| P-4 | The existing catalog editor tests pass unedited | the existing suite |
| P-5 | Rules apply per scope; `required` applies to the global value only | the field-rule check unit tests, and the parity test that refuses each widened field's tightened rule on **every** registered writer of it at every scope it writes (create, update, both scoped writers, the bulk item, the duplicate, the copy to channels, the URL-key and scope writes, each from the WP that registers it; `renameValueKey` is not a writer, D-300.50; D-300.35) |
| P-6 | The fixture overlay switched off gives P-1 | the off-state integration test |

## §3 The renderer seam

`EditorField` gains three optional props that the kit fills from the effective field: `labelOverride`,
`helpOverride` and `presentationReadOnly`. `DeclaredFormSection`'s renderer for a product key returns
`<EditorField … />` with those props. Scope view, inheritance and `globalOnly` are untouched. A
section that is not adopted renders exactly as it does today, and accepts no override. The
divergence report and the operator screen list it as `not-adopted`, so a release can stop between
sections.

For `gallery` and `attachments` the renderer returns the existing zone mount and section component,
with `labelOverride` as the heading and `helpOverride` as its description. Neither key accepts
`readOnly`. Positions apply within a tab only (D-300.82).

### §3.1 The attribute family (WP-P7a; FR-123, D-300.83 to D-300.89)

- **The tab.** The Attributes tab renders `DeclaredFormProvider` around `FormLayoutTabNotice
  tab="attributes"`, then `DeclaredFormSection section="attributes"`, as the Media tab does.
- **The family's renderer.** The renderer of `attributeValues.*` is the grid that
  `ProductAttributesTab.tsx` renders today, with the Page Builder content cards after the members as
  now. The family's `labelOverride` and `helpOverride` become a heading and a one-line description
  above the grid. With neither set, nothing is added (D-300.89).
- **Members.** Each member is one `EditorField` at `attribute:<code>`, wrapped as before, with
  `labelOverride` and `helpOverride` from its `forms[].members` entry, resolved in the reader's
  language by the kit's effective-text resolver. There is no `presentationReadOnly`: a member takes
  no `readOnly` (D-300.38).
- **Order.** The order of `data.attributes`, after `declaredFamilyMembers` applies the served
  positions (D-300.85).
- **Existence.** A member that is not in `data.attributes` is dormant, or, when
  `GET /api/v1/admin/catalog/attributes/:idOrKey` answers `404`, listed by the Attributes tab's
  notice (D-300.86, D-300.87).
- **Mounts.** Every member keeps its `product.editor.field.after` mount as its `note`, with
  `fieldPath: attributeValues.<code>` and the same props. The family's renderer stays in
  `ProductAttributesTab.tsx`, so that the mount stays in that file and P-2's per-file count (one,
  plus one per attribute row at runtime) holds.
- **Notice labels.** `KEY_LABELS` names `attributeValues.*` as the Attributes tab, so a `position`
  that moves the family to another tab is listed as kept.
