/**
 * `@endora-commerce/page-builder-admin` — the admin-side page-builder **chrome**:
 * the header actions, the asset and catalog field factories, the colour palette,
 * the component overlay bridge, the action-bar target and the empty-canvas
 * predicate.
 *
 * ## Why this is a package and not a directory in `cms`
 *
 * Every file behind this barrel lived in `admin/src/modules/cms/components/`
 * and named `cms` nowhere — 1887 lines that `cms`, `blog` and `invoices` all
 * render, in `cms` because `cms` was the first builder written and for no other
 * reason (D-192; `admin-component-contribution.md` Z1.2). `cms` owning it is the
 * inversion D-192 refused, one hop out: `transactional_emails` would have had to
 * depend on `cms` in order to build an e-mail.
 *
 * The kit refuses it for two reasons of **shape** that survive repairing every
 * reach: R7, because every file here is a Puck component or field factory and
 * the kit is what all 66 module packages' admin layers compile against, so
 * `@puckeditor/core` would sit behind the admin design system for every one of
 * them; and R5, because the kit publishes what the admin already uses rather
 * than arriving as a barrel.
 *
 * So: a fourth member of the `page-builder` family beside
 * `@endora-commerce/page-builder-core`, `@endora-commerce/cms-components` and
 * `@endora-commerce/email-components`, in D-108's one `linked` group.
 *
 * ## Two subpaths
 *
 * `.` is this — the chrome any builder composes. `./email` is the e-mail builder
 * that composes it, which `newsletter` and `transactional_emails` render.
 *
 * `admin/src` keeps a re-export shim at each old `modules/cms/components/…`
 * path, so `cms`' own screens reach these bindings by the specifier they always
 * used and the forwarding is the identity rather than a copy — which matters
 * here more than it does for a stateless helper: `ColorPaletteProvider` is a
 * React context and `action-bar-target` is a module-scoped store, and two copies
 * of either are a `null` context and an action bar that never updates.
 */
export { emptyPageBuilderData, hasUnsavedCanvas, isEmptyPageBuilderData } from './chrome/page-builder-data.js';
export { CanvasPlaceholder, useEditorRead } from './chrome/editor-read.js';
export type { EditorRead } from './chrome/editor-read.js';
export { ignoreLoadCompletion, useLoadCompletionFilter } from './chrome/load-completion.js';
export type { LoadCompletionFilter } from './chrome/load-completion.js';
export {
  getActionBarTarget,
  getHoverActionBarTarget,
  getSelectedActionBarTarget,
  setHoverActionBarTarget,
  setSelectedActionBarTarget,
  useActionBarTarget,
} from './chrome/action-bar-target.js';
export type { ActionBarTarget } from './chrome/action-bar-target.js';
export { QuickTooltip, wrapQuickTooltip } from './chrome/QuickTooltip.js';
export { canvasUnscale, RowLayoutFlyout } from './chrome/RowLayoutFlyout.js';
export { PageBuilderOverlayBridge } from './chrome/PageBuilderOverlayBridge.js';
export { usePuckChrome, withRootNameLabel } from './chrome/puck-chrome.js';
export type { PuckChrome, PuckSubject } from './chrome/puck-chrome.js';
export { PageBuilderHeaderActions } from './chrome/PageBuilderHeaderActions.js';
export type { ApplyTemplateOption, PageBuilderHeaderActionsProps } from './chrome/PageBuilderHeaderActions.js';
export {
  createFileAssetField,
  createImageAssetField,
  createImageSourceField,
  createImageUrlField,
  createSlideImageField,
  createVideoAssetField,
  AdminImagePicker,
  inputClassName,
  pickedImageFromAsset,
  pickerButtonClass,
} from './chrome/AssetPickers.js';
export type { SlideImageValue } from './chrome/AssetPickers.js';
export {
  createCategorySlugField,
  createCategorySlugsField,
  createProductSlugField,
  createProductSlugsField,
} from './chrome/CatalogPickers.js';
export { PageBuilderColorPaletteProvider } from './chrome/ColorPaletteProvider.js';
export { PageBuilderFieldText, pageBuilderFieldTextBundleKey } from './chrome/FieldTextProvider.js';
export { ColorPaletteModal } from './chrome/ColorPaletteModal.js';
export {
  getPageBuilderColorPalette,
  getPageBuilderDescriptor,
  putPageBuilderColorPalette,
} from './chrome/cms-page-builder-api.js';
export {
  PAGE_BUILDER_EDITOR_SETTINGS_STORAGE_KEY,
  PAGE_BUILDER_EDITOR_TWO_COLUMN_MIN_WIDTH,
  PageBuilderEditorLayout,
  usePageBuilderEditorSettingsPanel,
} from './chrome/PageBuilderEditorLayout.js';
export type {
  PageBuilderEditorLayoutProps,
  PageBuilderEditorSettingsPanel,
} from './chrome/PageBuilderEditorLayout.js';
// Issue #1540 — a builder's first load: the three-pane skeleton, not a grey sentence.
export { PageBuilderLoadingSkeleton } from './chrome/PageBuilderLoadingSkeleton.js';
export type { PageBuilderLoadingSkeletonProps } from './chrome/PageBuilderLoadingSkeleton.js';
// Feature 163 — the shared fields of the reshaped blocks (research R-9, R-11):
// one `LinkValue` field, the `ButtonSpec[]` list and the `ResponsiveImage`
// field. `createButtonLinkSlugField` is `cms`' old slug-only link target, moved
// here from `cms`' admin components (feature 163, T016) and kept until `cms.Button` and
// `cms.Hero` are reshaped onto `createLinkField`.
export {
  LINK_KINDS,
  LinkFieldControl,
  createButtonLinkSlugField,
  createLinkField,
  // Feature 169: the in-page anchor picker as a field of its own (`cms.PageNavigation`).
  createAnchorField,
} from './chrome/LinkField.js';
export type { LinkFieldControlProps, LinkFieldOptions } from './chrome/LinkField.js';
export { DEFAULT_BUTTON_SPEC, createButtonListField, createButtonSpecField } from './chrome/ButtonListField.js';
export type { ButtonListFieldOptions, ButtonSpecFieldOptions } from './chrome/ButtonListField.js';
export { ResponsiveImageControl, ResponsiveRatioControl, createResponsiveImageField } from './chrome/ResponsiveImageField.js';
export type { ResponsiveImageControlProps, ResponsiveRatioControlProps } from './chrome/ResponsiveImageField.js';
export { listPageBuilderLinkPages } from './chrome/cms-page-builder-api.js';
// Feature 163, R17 (T220): a post listing's blog category, picked from the blog's categories.
export { BlogCategoryFieldControl, createBlogCategorySlugField, flattenBlogCategories } from './chrome/BlogCategoryPicker.js';
// Feature 169 (US7): `newsletter.Signup`'s topic tag and subscriber attribute, picked from the newsletter's lists.
// Feature 196: its consents, picked from the newsletter's consent definitions, and the legacy label's notice.
export {
  NewsletterConsentCodeControl,
  NewsletterCustomFieldControl,
  NewsletterLegacyConsentLabelNotice,
  NewsletterLegacyConsentLabelPuckControl,
  NewsletterRequiredConsentsNotice,
  NewsletterTagCodeControl,
  createNewsletterConsentCodeField,
  createNewsletterCustomFieldField,
  createNewsletterRequiredConsentsNoticeField,
  createNewsletterTagCodeField,
  withNewsletterAttributePick,
} from './chrome/NewsletterPickers.js';
export type { NewsletterAttributePick } from './chrome/NewsletterPickers.js';
// Feature 170 (FR-004): the form of a `forms.Form` block, picked from the forms the editor may see.
export { FormPickerControl, createFormPickerField } from './chrome/FormPickers.js';
export { fetchStoredProducts, type StoredProduct } from './chrome/stored-products.js';
