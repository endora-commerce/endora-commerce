# Variant picker and product page for configurable products (issue #377)

The design as proposed. What was decided, and where the build is simpler, is in `plan.md`.

Design only. Laws are from `.claude/skills/ux-laws/SKILL.md`. Copy is given as EN / PL.

## 0. What exists today (read from the code)

- `storefront/components/VariantPicker.tsx` lists one link per variant (`?variant=<sku>`), with raw
  keys (`Colour: red`). It sits after the buy buttons (`p/[slug]/page.tsx`, after
  `product.buttons.after`). Out-of-stock entries get `pointer-events-none`, but a keyboard user can
  still follow the link.
- The stock badge at the top is the **product's** (`getStorefrontProductStock(product.id)`). It
  never follows the variant.
- The product card's cart and quote icons add the product **without a variant**
  (`ProductCardActions.tsx`). The carts module has no rule that refuses this.
- The quote-request draft (`lib/rfqDraft.ts`) has no `variantId` and merges lines by product.
- Order lines have `variantSnapshot { sku, label }`, but nothing writes it. Order history shows only
  the variant SKU (`OrderItemRows.tsx:46`).
- Variant axes are not always option lists. `variant-axes.ts` allows `boolean`, `number`, `date`
  and `string` axes too.

## 1. The picker

### Controls

- One `<fieldset>` per axis, in the attribute set's order. The `<legend>` is the axis name plus
  the current value: **"Colour: Red"**. Without a value: **"Colour"**.
- Up to 8 options: native radio buttons, drawn as option chips (a `<label>` around each input).
  More than 8 options: a native `<select>`. Native controls give arrow keys and announcements for
  free (Jakob). Eight chips fit two rows at 360 px (Hick, Choice Overload).
- Options keep their `sortOrder`. An option that no variant uses is not shown.
- Labels: the option label in the page language. Boolean: Yes / Tak, No / Nie. Number and date:
  formatted for the locale. String: the value.
- An axis with only one value among the variants is shown as plain text ("Material: Cotton") and
  counts as chosen (Tesler).
- **1 axis, 3 options**: one chip row. When the three prices differ, each chip shows its price on
  a second line. With 3 axes, prices show only for a full combination.
- **3 axes, 40 variants** (for example 5 colours × 4 sizes × 2 materials): three chip rows. A
  12-size axis becomes a select.

### Place on the page

Title → SKU strip → price and stock → **picker** → selection summary → quantity → buy buttons. The
choice comes before the commitment, and the summary sits next to the button it unlocks
(Proximity, Uniform Connectedness). On a 360 px phone it is one column under the gallery. Chips
are at least 44 px high (`min-h-touch`), wrap with an 8 px gap, and long labels wrap inside the
chip (Fitts). The select is full width and 44 px high.

### Selection summary (also the live region)

One line under the picker, `role="status"`, rendered on the server so it exists before it changes.

| State | EN | PL |
| --- | --- | --- |
| Nothing chosen | Still to choose: Colour, Size, Material | Do wyboru: Kolor, Rozmiar, Materiał |
| Partial | Red. Still to choose: Size, Material | Czerwony. Do wyboru: Rozmiar, Materiał |
| Full | Red · M · Cotton — PLN 120.00 net · In stock · SKU TS-RED-M | Czerwony · M · Bawełna — 120,00 zł netto · Dostępny · SKU TS-RED-M |

Axis names follow a colon, so Polish needs no case endings.

### With JavaScript

- A small client enhancer wraps the server form. On change it calls `router.replace(url, { scroll:
  false })` in a transition. The server renders price, stock, gallery and buy buttons again.
  This keeps one rendering path for both modes.
- Focus stays on the radio that was chosen. Nothing moves it.
- Arrow keys check radios as they move. Only the last navigation counts. The summary is announced
  once, 500 ms after the last change, so arrowing does not flood the screen reader.
- The "Show selection" button is hidden once the enhancer has loaded.
- While the navigation runs: the buy area has `aria-busy="true"` and its submits wait. The old
  price stays on screen (no skeleton). Measured navigations here take about 70–130 ms (Doherty).

### Without JavaScript

- The picker is `<form method="get" action="/p/<slug>#variant-picker">`, the same pattern as
  `FilterPanel`. Radios are named `opt.<axisKey>`. A submit button: **Show selection / Pokaż
  wybór** (outline, not primary). No auto-submit, so WCAG 3.2.2 holds.
- Partial choice stays in the address: `/p/tee?opt.colour=red`. The page renders that partial
  state.
- A full choice resolves to a variant. The server redirects to `/p/tee?variant=TS-RED-M`, so each
  variant has one address.
- `#variant-picker` brings the page back to the picker. The wrapper has `tabindex="-1"` so
  keyboard focus starts there.

### Shared links

- `?variant=<sku>` checks every axis, opens that variant's image, and shows its price, stock and
  SKU. The canonical address stays the product without parameters (already so in
  `generateMetadata`).
- `?opt.*` reproduces a partial choice. `?variant=` wins when both are present.

## 2. Option states

States are worked out against the **other** current choices. Never colour alone.

| State | Looks like | Can be chosen | Words (visible / screen reader) |
| --- | --- | --- | --- |
| Available | plain chip | yes | label only |
| Out of stock (combination exists) | chip with a second line | yes, to see price, back-order or "notify me" | "Out of stock" / "Brak w magazynie" |
| Not in this combination | label struck through, dashed border | yes | screen reader suffix: "not available with your other choices" / "niedostępne przy pozostałych wyborach"; one visible line under the group: "Crossed out: not available with your other choices." / "Przekreślone: niedostępne przy pozostałych wyborach." |
| In a select | — | yes | text suffix: "XL — out of stock" / "XL — brak w magazynie"; "XXL — not with your other choices" / "XXL — niedostępne przy pozostałych wyborach" |

Disabled radios are skipped by arrow keys and hide the range, so no option is disabled.

**Choosing a crossed-out option.** The new value stays. Other choices stay if they still fit.
Choices that conflict are cleared, later axes first. The summary says:
"Your choice of Size was cleared: it does not exist with Blue." /
"Wybór (Rozmiar) wyczyszczono: nie występuje z opcją Niebieski."

**Unknown `?variant=`** (removed, inactive, other channel). Status 200, nothing chosen. A static
info notice with an icon, above the picker: "The variant in this link is no longer available.
Choose another one below." / "Wariant z tego linku nie jest już dostępny. Wybierz inny poniżej."
No redirect, so the buyer learns why.

Variants with a missing axis value (old data) are left out of the picker.

## 3. No choice or a partial choice

| Element | Behaviour |
| --- | --- |
| Price | Lowest price of the variants that fit the current choices, with the existing "from, depending on the variant" / "od, zależnie od wariantu". No "from" when they all cost the same. Net/gross mode as for the product. Quote-only stays quote-only. |
| Gallery | See §4. |
| Stock | "Availability depends on the variant" / "Dostępność zależy od wariantu", instead of the product badge. |
| SKU strip | The product SKU. It becomes the variant SKU on a full choice. |
| Add to basket, Add to quote, One-click, Add to list | Visible, enabled, labels unchanged (Von Restorff: the primary stays one and the same). |

**Pressing a buy button before the choice is complete:**

- With JavaScript: nothing is sent. Each unanswered fieldset gets `aria-invalid` and an error line
  linked with `aria-describedby`: "Required: choose an option." / "Wymagane: wybierz opcję."
  Focus goes to the first radio of the first unanswered axis.
- Without JavaScript: the server action answers `variant_required`. The page shows, above the
  button: "Choose a variant first. Still to choose: Size." / "Najpierw wybierz wariant. Do wyboru:
  Rozmiar." The same fieldset errors are rendered.
- The carts, quote-request, quick-order and shopping-list writes must refuse a configurable
  product without a variant. The UI rule is not enough.
- Out-of-stock variant chosen: `NotifyWhenAvailableDialog` gets the `variantId`. It already
  accepts one, but the page does not pass it.

## 4. Gallery on selection

- The strip shows the images that the variants matching the current choices name, in gallery
  order. When they name none, the whole gallery shows. So choosing only "Red" already shows the
  red photos.
- On a change, the main view keeps the current image if the new set contains it. Otherwise it
  opens the first image of the new set. With no choice it opens `base_image`, as today.
- No layout shift: the main view is a fixed square, and the strip is one 72 px row that scrolls.
  A change of set jumps without the slide animation.
- The summary adds "3 images for this selection." / "Zdjęcia dla tego wyboru: 3." only when the
  set changes.
- The server passes the filtered set and the opening image, so a page without JavaScript shows the
  right image. `GallerySwitcher` needs an `initialItemId` prop and a reset when the set changes.

## 5. Cards, list rows, basket and order

- **Card and list row**: for a configurable product, the cart and quote icons become one link,
  "Choose options" / "Wybierz wariant", with a sliders icon and the label visible.
  `aria-label`: "Choose options for {product}" / "Wybierz wariant: {product}". It goes to
  `/p/<slug>#variant-picker`. The heart is hidden. The price already says "from" through
  `priceVariesByVariant`. `ProductSummary.type` is already there.
- **Basket line and checkout summary**: product name, then a line in axis order:
  "Colour: Red · Size: M · Material: Cotton". The SKU line shows the variant SKU. The name links to
  `/p/<slug>?variant=<sku>`.
- **Mini-cart**: values only, "Red · M · Cotton", for width.
- **Order, order e-mail and documents**: the same line, from `variantSnapshot.label`, written once
  when the order is placed, in the order's language. It must start being written.
- **Shopping list**: the same line instead of "Variant {sku}".

## 6. Admin: images per variant

**Where**: the Variants tab (it is Global-only, like the gallery's image set). A second
`EditorSection` under the variants table: **"Variant images" / "Zdjęcia wariantów"**. Description:
"Choose which variants each image is for." / "Wybierz, dla których wariantów jest każde zdjęcie."

**How**: one row per gallery image, as in `GallerySection` (thumbnail, "Image 2 · file.jpg").
Each row has a `MultiCombobox` labelled "Shown for" / "Pokazywane dla", with grouped choices:

- "All variants" / "Wszystkie warianty"
- one per axis option: "Colour: Red", "Size: M"
- one per variant: its SKU

An image belongs to every variant that matches **any** chosen item. "Colour: Red" sets 8 variants
in one step. The choice is saved as image ids per variant (the decided model). On reading back,
the row shows "Colour: Red" again when the set of variants is exactly the red ones. Otherwise it
shows the SKUs.

Each row change runs one audited Command, applied at once, like the rest of the tab
(`ImmediateBadge`). The result goes to `InlineStatus`.

**Variants with no images**: the variants table gets an "Images" column. It shows up to 3
thumbnails and "+2", or muted text "Whole gallery" / "Cała galeria". Above the rows:
"8 of 40 variants name no images and show the whole gallery." / "Warianty bez zdjęć (pokazują całą
galerię): 8 z 40." This is information, not an error.

**Empty gallery**: `EmptyState` with "Add images on the Media tab first." / "Najpierw dodaj
zdjęcia na karcie Media.", and a button that opens that tab.

Admin plumbing: no new screen, so no new command-palette action. It uses the existing catalog
product write permission. EN/PL entries go in the catalog bundle.

## 7. States

| State | Storefront | Admin |
| --- | --- | --- |
| Loading | Server-rendered, so no first-load skeleton. During a JS change: `aria-busy`, old content stays. | `Skeleton` rows in the new section; table as today. |
| Error | Navigation fails: the radio goes back to the previous value. Below the picker: "We couldn't update the selection. Try again." / "Nie udało się zaktualizować wyboru. Spróbuj ponownie." with a "Try again" / "Spróbuj ponownie" button. | Destructive `Alert` with the API message; the row goes back to its previous value. |
| Empty (configurable, no sellable variants) | No picker, no buy buttons. Notice: "This product has no variants available right now." / "Ten produkt nie ma teraz dostępnych wariantów." | Existing "no variants" text; the images section is not shown. |
| One single variant | Chosen automatically. Axes shown as plain text ("Colour: Red"). Behaves like a simple product. | Section shows; "All variants" is the only useful choice. |
| All variants out of stock | Every option marked "Out of stock"; back-order and notify per variant. | — |
| Quote-only pricing | No prices or "from". The quote CTA still needs a full choice. | — |

## Primitives

**Reuse (storefront)**: `FilterPanel`'s GET form pattern, `PriceTag` / `BaseSalePriceBlock` /
`PdpPriceToggle`, `StockBadge`, `GallerySwitcher`, `ProductBuyActions`, `CartSubmitButton`,
`NotifyWhenAvailableDialog`, `CartLine`, `OrderItemRows`, `ShoppingListProductCell`,
`ProductCardActions`, `tForLocale`, the `h-touch` token, the semantic colour tokens.

**Reuse (admin)**: `EditorSection`, `Table`, `MultiCombobox`, `InlineStatus`, `Alert`,
`EmptyState`, `Skeleton`, `ImmediateBadge`, the `GallerySection` row layout, and
`selectVariantAxes` / `formatVariantAxisValue` from `variant-axes.ts`.

**Missing**:

- `VariantOptionGroup` (server component): a radio group drawn as chips. The storefront has no
  radio-group primitive. `FilterPanel` uses checkboxes in list rows.
- `VariantPickerEnhancer` (client, as low as possible): change → replace navigation, debounced
  announcement, hides the submit button.
- Pure functions, so SSR tests can assert them: `resolveSelection(axes, variants, query)` (state,
  missing axes, option states), `galleryForSelection`, `fromPrice`, `variantLabel(axes, values,
  locale)`.

## Decisions needed

1. **Address of a partial choice.** Recommend `opt.<axisKey>=<value>`, with a redirect to
   `?variant=<sku>` once the choice is complete.
2. **No default variant.** Recommend no preselection when there is more than one sellable variant.
   A wrong variant costs more in B2B than one extra tap. Auto-choose single variants and
   single-value axes.
3. **Choice required for all four actions** (the proposal). Recommend yes, enforced in the
   backend. This needs a `variantId` on the quote draft, merged by product and variant.
4. **Crossed-out options can be chosen.** Recommend yes: the choice clears conflicting values and
   says so.
5. **Images no variant names** (for example a drawing). Recommend they show only in the whole
   gallery, as decided. The admin "All variants" choice covers shared images.
6. **Saving variant images.** Recommend immediate per row (one Command for many variants), not the
   editor's staged Save. That matches the Variants tab.
7. **Option rules vs. per-variant ids.** Recommend per-variant ids, with the rule shown again
   when it matches. Variants added later get no images until the operator assigns them, and the
   "Whole gallery" count shows that.
8. **Configurable product with no variants.** Recommend no product-level quote. A quote also needs
   a variant.
9. **Colour swatches.** Out of scope: options have no colour value. Text chips for now.
