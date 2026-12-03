# Contract: per-block custom CSS

The contract a content editor, a deployment and a block author can rely on. The editor-facing part
is documented in `packages/modules/cms/docs/cms/index.md` and the block-author part in
`packages/modules/cms/docs/cms/extending-page-builder.md` (FR-012), in English and Polish.

## 1. What the editor writes

The text of one block's **Custom CSS** field (Advanced tab). It is read as the body of a style rule
whose element is the block's outer box:

```css
/* declarations — on the block's outer box */
--cmsc-hero-media-max-h: max(200px, 96svh - 21rem);

/* nested rules — relative to the block */
& .cmsc-pb-hero__body { letter-spacing: .01em; }
h2 { text-wrap: balance; }

/* nested conditional rules, with declarations or rules inside */
@media (min-width: 768px) {
  padding-block: 24px;
}
```

It names nothing that belongs to a particular block, so it can be pasted into another block as is.

## 2. Accepted

- Declarations, including custom properties.
- Nested style rules with any selector. Matching is confined to the block and its descendants.
- Nested `@media`, `@supports`, `@container` and `@scope`.
- Comments and strings, as long as they contain no `<` or `\`.

## 3. Refused on save (`422 PAGE_BUILDER_BLOCK_CSS_INVALID`)

| `reason` | Refused |
| --- | --- |
| `syntax` | text that does not parse (`line`, `column` given), or that parses but the render's lexical check would drop (a newline inside a string, a brace inside a custom property's value) |
| `scope-escape` | a `}` that closes the block's rule early |
| `at-rule` | `@import`, `@font-face`, `@keyframes`, `@property`, `@namespace`, `@charset`, `@layer`, `@page`, `@counter-style`, `@font-feature-values` and any other at-rule not listed in §2 |
| `resource` | `url(`, `image(`, `image-set(`, `-webkit-image-set(`, `src(`, `element(`, `-moz-element(` in any value |
| `overlay` | `position: fixed` (added after review: it covers the window whatever the layout) |
| `script` | `expression(` in a value; the properties `behavior` and `-moz-binding` |
| `character` | `<` or `\` anywhere |
| `length` | more than 4,000 characters |

The text is stored exactly as written. Whitespace-only text is stored as absent.

## 4. Rendered

```html
<div class="cmsc-pb-hide-on" data-pb-css="{hash}" …>
  <style>@scope ([data-pb-css="{hash}"]) { :scope { {text} } }</style>
  {block}
</div>
```

- `{hash}`: FNV-1a 32-bit of the text, 8 lowercase hex digits.
- Stored text that fails the render check renders neither the attribute nor the `<style>`.
- A block with no text renders exactly the markup it rendered before this feature.
- The same output is used in the editor canvas.
- `hideOn` wins over any `display` set here.

## 5. Supported targets

Class names inside blocks (`.cmsc-pb-*`) are internal and may change in any release. These custom
properties are a contract, changed only through the deprecation process
(`specs/conventions/contract-surface.md`):

| Property | Block | Effect |
| --- | --- | --- |
| `--cmsc-hero-media-max-h` | `cms.Hero` | Caps the height of the media above the content; the media keeps its width and is cropped around its focal point. Default `none`. |
| `--cmsc-social-icon-c` | `cms.Social` | The icon colour; override it in `& a:hover` / `& a:focus-visible`. |

## 6. Shared functions (`@endora-commerce/page-builder-core`)

```ts
// main barrel — no dependency, safe in the browser
export function blockCssHash(text: string): string;
export function scopeBlockCss(text: string | undefined): { hash: string; css: string } | null;

// subpath '@endora-commerce/page-builder-core/block-css' — postcss, backend only
export type BlockCssRefusalReason = 'syntax' | 'scope-escape' | 'at-rule' | 'resource' | 'script' | 'character' | 'length';
export interface BlockCssRefusal { reason: BlockCssRefusalReason; construct: string; line?: number; column?: number }
export function validateBlockCss(text: string): BlockCssRefusal | null;
/** Walks every language tree (content, zones, slots at any depth); the first refusal, with its block type. */
export function findBlockCssRefusalInTrees(languages: Record<string, unknown>): (BlockCssRefusal & { blockType: string }) | null;
```

The library cannot depend on `@endora-commerce/platform` (it is a peer of the browser packages), so
each module turns a refusal into `HttpError(422, PAGE_BUILDER_BLOCK_CSS_INVALID, …, { blockType,
reason, construct, line, column })` in a small guard of its own, beside its existing content guard.
