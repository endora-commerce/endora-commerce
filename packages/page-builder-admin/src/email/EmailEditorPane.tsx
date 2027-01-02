import '@endora-commerce/cms-components/styles.css';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Puck, type Config, type ComponentConfig, type Data, type PuckAction } from '@puckeditor/core';
// Not `puck.css`: that one imports a font from a foreign host, which the content policy refuses (#3069).
import '@puckeditor/core/no-external.css';
import { Eye, Monitor, Smartphone } from 'lucide-react';
import {
  applyEmailRowLayoutPreset,
  buildSampleVariableContext,
  DEFAULT_ORDER_ITEMS_SAMPLE,
  defaultEmailBuilderConfig,
  EmailBrandingPreviewProvider,
  EmailEmbedsProvider,
  EmailPreviewMessagesProvider,
  filterEmailPaletteByVariables,
  findEmailRowById,
  isAutomaticProductHref,
  NEWSLETTER_LAYOUT_TEXT_KEYS,
  newsletterLayoutTexts,
  replaceEmailRowInData,
  renderDirectives,
  renderEmailHtml,
  renderWithUnsubscribeLink,
  sampleOrderDiscountsText,
  sampleOrderSummaryText,
  useEmailBrandingPreview,
  useEmailPreviewMessages,
  withCatalogLinks,
  type EmailBlockRenderers,
  type EmailCatalogLinks,
  type EmailEmbeds,
  type EmailLayoutTexts,
  type EmailRenderEmbeds,
  type EmailRowLayoutPresetId,
  type EmailRowProps,
  type PuckDataTree,
} from '@endora-commerce/email-components';
import { LAYOUT_TEXT_KEYS } from '@endora-commerce/email-components/defaults/layout-texts';
import {
  buildPaletteCategories,
  contextAdmits,
  countComponentNames,
  contentDefaultsFromBundle,
  filterConfigByContext,
  PageBuilderContentLocaleProvider,
  useContentLocale,
  type PageBuilderContext,
} from '@endora-commerce/page-builder-core';
import { withMissingBlockPlaceholders } from '@endora-commerce/cms-components';
import { useBlockContributions } from '@endora-commerce/admin-kit/zones';
import {
  hasInvalidColumnPlacement,
  PUCK_LEGACY_DND,
  EMAIL_INITIAL_UI,
  EMAIL_VIEWPORTS,
  shouldRevertPuckAction,
  toPuckItemArray,
  withPuckLegacySideBar,
} from '@endora-commerce/page-builder-core/editor';
import { categoryHasSlug, pickLocalized, type CmsPageBuilderDescriptor } from '@endora-commerce/contracts';
import { Button } from '@endora-commerce/admin-kit/ui';
import { apiClient, cn, pickLocalizedEntry } from '@endora-commerce/admin-kit/lib';
import {
  createImageAssetField,
  createImageSourceField,
  createImageUrlField,
} from '../chrome/AssetPickers.js';
import {
  createCategorySlugsField,
  createProductSlugField,
  createProductSlugsField,
} from '../chrome/CatalogPickers.js';
import { fetchStoredProducts } from '../chrome/stored-products.js';
import { PageBuilderColorPaletteProvider } from '../chrome/ColorPaletteProvider.js';
import { PageBuilderHeaderActions } from '../chrome/PageBuilderHeaderActions.js';
import { useLoadCompletionFilter } from '../chrome/load-completion.js';
import { usePuckChrome, withRootNameLabel } from '../chrome/puck-chrome.js';
import { PageBuilderOverlayBridge } from '../chrome/PageBuilderOverlayBridge.js';
import {
  getPageBuilderColorPalette,
  getPageBuilderDescriptor,
} from '../chrome/cms-page-builder-api.js';
import { getEmailBranding } from './email-templates-api.js';
import { fetchAssetDetail, ModalDialog } from '@endora-commerce/admin-kit/components';
import { toAbsoluteAssetUrl } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext, useTranslationIn } from '@endora-commerce/admin-kit/i18n';
import { emailRichTextContentField, emailHtmlFromRichContent } from './EmailRichTextField.js';
import { emailTextareaWithVariablesField } from './EmailVariableFields.js';
import { createEmailBuilderEditorPlugin } from './email-builder-plugin.js';
import { useEmailVariables, type EmailVariableItem } from './EmailVariablesProvider.js';
import { EmailBuilderActionBar } from './EmailBuilderActionBar.js';
import { EmailRowLayoutPicker } from './EmailRowLayoutPicker.js';
import {
  previewOrderLabelsFrom,
  usePreviewCoreMessages,
  type PreviewOrderLabels,
} from './preview-order-labels.js';
import {
  composeEmailBlocks,
  EmailBlockRenderersProvider,
  loadEmailBlockRenderers,
  useEmailBlockRenderers,
  type LoadedEmailBlockRenderers,
} from './email-block-editor-config.js';
import { withEmailFieldLabels } from './email-field-labels.js';

export type EmailPreviewWidth = 600 | 320;

const emptyData: Data = { root: { props: {} }, content: [] };
const NO_PREVIEW_MESSAGES: Readonly<Record<string, string>> = {};
const CANVAS_WIDTH: EmailPreviewWidth = 600;
const emailBuilderPlugin = createEmailBuilderEditorPlugin();

/** A contribution that was ignored or failed is the operator's console's to know. */
function reportBlockContribution(message: string): void {
  console.warn(message);
}

function collectEmailRowIds(data: Data): Set<string> {
  const ids = new Set<string>();
  const visit = (items: ReturnType<typeof toPuckItemArray>): void => {
    for (const item of items) {
      if (item.type === 'transactional_emails.EmailRow' && typeof item.props.id === 'string') {
        ids.add(item.props.id);
      }
      for (const value of Object.values(item.props)) {
        const nested = toPuckItemArray(value);
        if (nested.length > 0) visit(nested);
      }
    }
  };
  visit(toPuckItemArray(data.content));
  for (const zoneItems of Object.values(data.zones ?? {})) {
    visit(toPuckItemArray(zoneItems));
  }
  return ids;
}

export interface EmailEmbedCodeOption {
  label: string;
  value: string;
}

export interface EmailEditorPaneProps {
  data: Data;
  onChange: (data: Data) => void;
  /**
   * Issue #3034 — takes the document the canvas completes by itself while it
   * loads (a block's `resolveData`: the logo's address, a table's padded rows).
   * Nobody edited anything, so a host that compares its draft with the stored
   * document must not hear it as an edit. Without this handler it reaches
   * `onChange`, as it always has.
   */
  onLoadNormalized?: (data: Data) => void;
  editorKey: string;
  builderContext?: PageBuilderContext;
  /** The blocks *Insert block* offers. A host that embeds none leaves it out, and the block is not offered. */
  blockOptions?: EmailEmbedCodeOption[];
  /** The templates *Insert template* offers, in the same way. */
  templateOptions?: EmailEmbedCodeOption[];
  embeds?: EmailEmbeds;
  /** Block/template trees for expanding EmailInsert* in HTML preview. */
  embedTrees?: EmailRenderEmbeds;
  /** Active content language — localizes built-in order sample strings / headers. */
  previewLanguage?: string | null;
  salesChannelId?: string | null;
  /**
   * The document is a block other e-mails embed. Its preview gets no unsubscribe
   * line, which a newsletter send adds to a whole e-mail without the link.
   */
  fragment?: boolean;
  /** Optional extra sample context (merged into preview variables). */
  previewExtras?: Record<string, unknown>;
  /** Save current canvas as an email template (TE templates store). */
  onSaveAsTemplate?: (meta: { name: string; code: string }, data: Data) => void | Promise<void>;
  /** List templates for the Apply template picker. */
  onListTemplatesForApply?: () => Promise<Array<{ id: string; label: string }>>;
  /** Load a template layout to replace the canvas. */
  onResolveTemplateLayout?: (templateId: string) => Data | Promise<Data>;
  /**
   * Issue #3238 — opens the e-mail for an operator who may read it and not
   * change it. The canvas still renders and the preview still opens; nothing
   * else that changes the document is offered or reaches the host: no block
   * palette, no drag and drop, no field edits, no row layout actions, no
   * template or Clear canvas entries, no undo or redo shortcuts, and no
   * `onChange` or `onLoadNormalized` call, so a host has nothing to save.
   */
  readOnly?: boolean;
}

/** What Puck lets a read-only operator do to a block: nothing. */
const READ_ONLY_PERMISSIONS = { drag: false, duplicate: false, delete: false, edit: false, insert: false } as const;

/** Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl/Cmd+Y — Puck's undo and redo shortcuts. */
function isHistoryShortcut(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && (event.code === 'KeyZ' || event.code === 'KeyY');
}

/**
 * Keeps the undo and redo shortcuts from Puck while the pane is read-only.
 * Puck listens on the page's document and on the canvas frame's, so the
 * shortcut is stopped on the way down, at each window, before either sees it.
 */
function useBlockedHistoryShortcuts(active: boolean, container: React.RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!active) return undefined;
    const stop = (event: KeyboardEvent): void => {
      if (!isHistoryShortcut(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const windows = new Set<Window>();
    const attach = (target: Window | null | undefined): void => {
      if (!target || windows.has(target)) return;
      windows.add(target);
      target.addEventListener('keydown', stop, true);
    };
    const attachFrames = (): void => {
      container.current?.querySelectorAll('iframe').forEach((frame) => {
        attach(frame.contentWindow);
        frame.addEventListener('load', () => attach(frame.contentWindow));
      });
    };
    attach(window);
    attachFrames();
    const observer =
      typeof MutationObserver === 'undefined' || !container.current
        ? null
        : new MutationObserver(attachFrames);
    if (observer && container.current) observer.observe(container.current, { childList: true, subtree: true });
    return () => {
      observer?.disconnect();
      windows.forEach((target) => target.removeEventListener('keydown', stop, true));
    };
  }, [active, container]);
}

const PREVIEW_PLACEHOLDER_LOGO = 'https://placehold.co/160x48?text=Logo';
const PREVIEW_UNSUBSCRIBE_URL = 'https://shop.example/newsletter/unsubscribe?token=preview';

/**
 * The sample `unsubscribeUrl` a preview is given (issue #862). Only a newsletter
 * send carries one; a transactional e-mail has none, and since #861 its footer
 * drops the Unsubscribe link when the URL is empty. The preview shows what a
 * real send of this kind shows.
 */
function previewUnsubscribeUrl(builderContext: PageBuilderContext): Record<string, string> {
  return builderContext === 'newsletter' ? { unsubscribeUrl: PREVIEW_UNSUBSCRIBE_URL } : {};
}

/**
 * The default footer's texts as a send of this kind reads them: the edited language's `core` bundle,
 * then the built-in ones. A newsletter words the reason for itself (issue #3736).
 */
function previewLayoutTexts(
  builderContext: PageBuilderContext,
  language: string,
  messages: Readonly<Record<string, string>>,
): { layoutTexts: EmailLayoutTexts } {
  const newsletter = builderContext === 'newsletter';
  const keys = newsletter ? NEWSLETTER_LAYOUT_TEXT_KEYS : LAYOUT_TEXT_KEYS;
  const footerReason = messages[keys.footerReason]?.trim();
  const footerUnsubscribe = messages[keys.footerUnsubscribe]?.trim();
  const resolved: EmailLayoutTexts = {
    ...(footerReason ? { footerReason } : {}),
    ...(footerUnsubscribe ? { footerUnsubscribe } : {}),
  };
  return { layoutTexts: newsletter ? newsletterLayoutTexts(language, resolved) : resolved };
}


/** The stored trees of the e-mail blocks and templates: by code, then by content language. */
export interface StoredEmailEmbeds {
  blocks: Record<string, Record<string, PuckDataTree>>;
  templates: Record<string, Record<string, PuckDataTree>>;
}

/** Each embed's tree for `language` (issue #2602): exact, primary, English, then any. */
export function emailEmbedsIn(stored: StoredEmailEmbeds, language: string | null | undefined): EmailRenderEmbeds {
  const pick = (trees: Record<string, Record<string, PuckDataTree>>): Record<string, PuckDataTree> => {
    const picked: Record<string, PuckDataTree> = {};
    for (const [code, content] of Object.entries(trees)) {
      const tree = pickLocalizedEntry(content, language);
      if (tree) picked[code] = tree;
    }
    return picked;
  };
  return { blocks: pick(stored.blocks), templates: pick(stored.templates) };
}

/**
 * Canvas preview for an embedded block/template. Resolves branding (and other
 * sample) directives so `{{var branding.logoUrl}}` becomes a real `<img src>`.
 */
function EmbedPreviewHtml({
  content,
  builderContext,
  nested,
}: {
  content: Record<string, unknown>;
  builderContext: PageBuilderContext;
  nested?: StoredEmailEmbeds;
}): React.ReactElement {
  const { logoUrl } = useEmailBrandingPreview();
  // The contributed renderers the pane loaded (feature 141): an embedded block
  // or template may hold a module's block, and it has to draw here as it does
  // in the message.
  const blockRenderers = useEmailBlockRenderers();
  // The `core` bundle of the edited language, which the pane provides; empty outside one.
  const messages = useEmailPreviewMessages();
  // The language being edited (the pane names it to the canvas); outside a
  // pane, the admin's.
  const { language: adminLanguage } = useTranslationContext();
  const contentLocale = useContentLocale();
  // Issue #2602 — the edited language's tree: exact, primary, English, then any.
  const language = contentLocale ?? adminLanguage;
  const tree = pickLocalizedEntry(content as Record<string, PuckDataTree>, language);
  const raw = renderEmailHtml(withCatalogLinks(tree, PREVIEW_LINKS), {
    document: false,
    language,
    ...previewLayoutTexts(builderContext, language, messages),
    blockRenderers,
    ...(nested ? { embeds: withCatalogLinks(emailEmbedsIn(nested, language), PREVIEW_LINKS) } : {}),
  });
  const html = renderDirectives(
    raw,
    {
      branding: {
        logoUrl: logoUrl || PREVIEW_PLACEHOLDER_LOGO,
        accentColor: '#1f2937',
      },
      ...previewUnsubscribeUrl(builderContext),
    },
    { escape: true },
  );
  return <SandboxedEmailHtml html={html} />;
}

/**
 * Draws rendered e-mail HTML inside a frame whose sandbox withholds scripts, so markup from a
 * block or template cannot run in the editor's document. `allow-same-origin` (without
 * `allow-scripts`) is what lets the frame be sized to its content; the frame ignores the pointer
 * so a click still selects the block in the canvas.
 */
function SandboxedEmailHtml({ html }: { html: string }): React.ReactElement {
  const t = useTranslation('core');
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    let observer: ResizeObserver | undefined;
    const measure = (): void => {
      // The body, not the root: the root is never shorter than the frame's own viewport.
      const body = frame.contentDocument?.body;
      if (body) setHeight(Math.ceil(body.getBoundingClientRect().height));
    };
    const onLoad = (): void => {
      measure();
      const body = frame.contentDocument?.body;
      observer?.disconnect();
      if (body && typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(measure);
        observer.observe(body);
      }
    };
    frame.addEventListener('load', onLoad);
    if (frame.contentDocument?.URL === 'about:srcdoc' && frame.contentDocument.readyState === 'complete') {
      onLoad();
    }
    return () => {
      frame.removeEventListener('load', onLoad);
      observer?.disconnect();
    };
  }, [html]);

  return (
    <iframe
      ref={frameRef}
      title={t('pageBuilder.emailPreview.embedTitle')}
      sandbox="allow-same-origin"
      srcDoc={`<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0}body{display:flow-root}</style></head><body>${html}</body></html>`}
      style={{ display: 'block', width: '100%', height, border: 0, pointerEvents: 'none' }}
      tabIndex={-1}
    />
  );
}

/**
 * Canvas preview of an embedded block or template. `builderContext` is the
 * editor's: the sample Unsubscribe link is drawn for `'newsletter'` only.
 */
function previewNode(
  content: Record<string, unknown>,
  builderContext: PageBuilderContext = 'email',
  /** What the previewed tree embeds itself, such as a template's header and footer blocks. */
  nested?: StoredEmailEmbeds,
): ReactNode {
  return <EmbedPreviewHtml content={content} builderContext={builderContext} {...(nested ? { nested } : {})} />;
}

const STOREFRONT_BASE_URL = (
  (import.meta.env.VITE_STOREFRONT_BASE_URL as string | undefined) ?? 'http://localhost:3000'
).replace(/\/+$/, '');

function toAbsoluteStorefrontUrl(pathOrUrl: string): string {
  if (!pathOrUrl) return '';
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  if (pathOrUrl.startsWith('/')) return `${STOREFRONT_BASE_URL}${pathOrUrl}`;
  return pathOrUrl;
}

/**
 * A category's name in the language being edited: categories keep their per-language map (feature
 * 174, `contracts/readers.md` "Not readers"); a product's name is one Global string, read as it is.
 * Issue #2602 — `pickLocalized`'s order (exact, primary, English, any name), not Polish first.
 */
function pickCategoryName(name: Record<string, string> | string, fallback: string, language: string): string {
  if (typeof name === 'string') return name || fallback;
  return pickLocalized(name, language) || fallback;
}

/** Feature 174 (FR-031) — the product's Global name, else the fallback. */
function productTitle(name: string, fallback: string): string {
  return name || fallback;
}

async function resolveProductForCard(slug: string): Promise<{
  productId: string;
  productSlug: string;
  title: string;
  sku: string;
  imageSrc: string;
}> {
  if (!slug) {
    return { productId: '', productSlug: '', title: 'Select a product', sku: '', imageSrc: '' };
  }
  const [product] = await fetchStoredProducts([slug]);
  if (!product) {
    return {
      productId: '',
      productSlug: slug,
      title: slug,
      sku: '',
      imageSrc: '',
    };
  }
  let imageSrc = '';
  try {
    const gallery = await apiClient.get<{
      data: Array<{ assetId: string; labels: string[]; position: number }>;
    }>(`/api/v1/admin/catalog/products/${product.id}/gallery`);
    const ordered = [...gallery.data].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const preferred =
      ordered.find((g) => g.labels?.includes('thumbnail')) ??
      ordered.find((g) => g.labels?.includes('small_image')) ??
      ordered.find((g) => g.labels?.includes('base_image')) ??
      ordered[0];
    if (preferred?.assetId) {
      const asset = await fetchAssetDetail(preferred.assetId);
      imageSrc = toAbsoluteAssetUrl(asset.url);
    }
  } catch {
    /* no gallery */
  }
  return {
    productId: product.id,
    productSlug: product.slug,
    title: productTitle(product.name, product.slug),
    sku: product.sku,
    imageSrc,
  };
}

async function resolveCategoryForGrid(slug: string, language: string): Promise<{
  categoryId: string;
  categorySlug: string;
  title: string;
  imageSrc: string;
}> {
  if (!slug) {
    return { categoryId: '', categorySlug: '', title: '', imageSrc: '' };
  }
  const res = await apiClient.get<{
    data: Array<{
      id: string;
      slug: string;
      formerSlugs?: string[];
      name: Record<string, string> | string;
      mainImageAssetId?: string | null;
    }>;
  }>('/api/v1/admin/catalog/categories');
  const category = res.data.find((c) => categoryHasSlug(c, slug));
  if (!category) {
    return {
      categoryId: '',
      categorySlug: slug,
      title: slug,
      imageSrc: '',
    };
  }
  let imageSrc = '';
  if (category.mainImageAssetId) {
    try {
      const asset = await fetchAssetDetail(category.mainImageAssetId);
      imageSrc = toAbsoluteAssetUrl(asset.url);
    } catch {
      /* ignore */
    }
  }
  return {
    categoryId: category.id,
    categorySlug: category.slug,
    title: pickCategoryName(category.name, category.slug, language),
    imageSrc,
  };
}

/**
 * A product card's link as it is stored (issue #3269): the one the author typed, or none for the
 * product's own page, whose address is built when the e-mail is sent, for its channel and language.
 * An address the builder wrote before that is dropped. `last` is what the card held before this
 * change, `null` when the document is opened.
 */
function productCardLink(
  props: Record<string, unknown>,
  last: Record<string, unknown> | null,
): { href: string; hrefTyped: boolean } {
  const href = typeof props['href'] === 'string' ? props['href'] : '';
  const typed = href !== '' && (props['hrefTyped'] === true || (last !== null && last['href'] !== href));
  if (isAutomaticProductHref({ ...props, hrefTyped: typed })) return { href: '', hrefTyped: false };
  return { href: toAbsoluteStorefrontUrl(href), hrefTyped: true };
}

/** The id a product grid already holds for `slug`, for a product no longer found by that key. */
function storedProductId(items: unknown, slug: string): string {
  const stored = (Array.isArray(items) ? (items as Array<Record<string, unknown>>) : []).find(
    (item) => item?.['productSlug'] === slug,
  );
  return typeof stored?.['productId'] === 'string' ? stored['productId'] : '';
}

/**
 * Stands for every product and category link in a preview, so the button is drawn as it is in the
 * message. The real address depends on the sales channel, and a preview opens no link.
 */
const PREVIEW_LINK = { get: (): string => '#' };
const PREVIEW_LINKS: EmailCatalogLinks = { products: PREVIEW_LINK, categories: PREVIEW_LINK };

/** `language` is the one being edited: the category grid names its cards in it. */
function withEditorFields(base: Config, language: string): Config {
  const components: Record<string, ComponentConfig> = { ...(base.components ?? {}) };

  const patchTextarea = (name: string, fieldKey: string): void => {
    const c = components[name];
    if (!c?.fields?.[fieldKey]) return;
    components[name] = {
      ...c,
      fields: {
        ...c.fields,
        [fieldKey]: {
          ...emailTextareaWithVariablesField,
          label: (c.fields[fieldKey] as { label?: string }).label,
        },
      },
    } as ComponentConfig;
  };

  patchTextarea('transactional_emails.EmailText', 'text');
  patchTextarea('transactional_emails.EmailHeading', 'text');
  patchTextarea('transactional_emails.EmailCallout', 'text');
  patchTextarea('transactional_emails.EmailFooterLegal', 'text');

  const rich = components['transactional_emails.EmailRichText'];
  if (rich) {
    components['transactional_emails.EmailRichText'] = {
      ...rich,
      fields: {
        ...rich.fields,
        content: emailRichTextContentField,
        align: rich.fields?.['align'],
      },
      resolveData: async ({ props }, { changed }: { changed: Record<string, boolean> }) => {
        if (changed['content'] || (!props['html'] && props['content'])) {
          return {
            props: {
              ...props,
              html: emailHtmlFromRichContent(props['content']) || props['html'] || '',
            },
          };
        }
        return { props };
      },
    } as ComponentConfig;
  }

  const image = components['transactional_emails.EmailImage'];
  if (image) {
    components['transactional_emails.EmailImage'] = {
      ...image,
      fields: {
        ...image.fields,
        imageSource: createImageSourceField(),
        src: createImageUrlField('Image URL'),
        assetId: createImageAssetField('Image'),
      },
      resolveData: async ({ props }) => {
        const source = props.imageSource === 'library' ? 'library' : 'url';
        let src = typeof props.src === 'string' ? props.src : '';
        const assetId = typeof props.assetId === 'string' ? props.assetId : '';
        if (source === 'library' && assetId) {
          try {
            const detail = await fetchAssetDetail(assetId);
            src = toAbsoluteAssetUrl(detail.url);
          } catch {
            /* keep */
          }
        }
        if (source === 'url') {
          return { props: { ...props, imageSource: 'url', assetId: '', src } };
        }
        return { props: { ...props, imageSource: 'library', assetId, src } };
      },
    } as ComponentConfig;
  }

  const productCard = components['catalog.EmailProductCard'];
  if (productCard) {
    components['catalog.EmailProductCard'] = {
      ...productCard,
      fields: {
        ...productCard.fields,
        productSlug: createProductSlugField(),
      },
      resolveData: async ({ props }, { lastData }: { lastData?: { props?: Record<string, unknown> } | null }) => {
        const slug = typeof props.productSlug === 'string' ? props.productSlug : '';
        const link = productCardLink(props, lastData?.props ?? null);
        if (!slug) {
          return {
            props: {
              ...props,
              productId: '',
              title: 'Select a product',
              sku: '',
              imageSrc: '',
              ...link,
            },
          };
        }
        try {
          const resolved = await resolveProductForCard(slug);
          const priceOverride = typeof props.price === 'string' ? props.price : '';
          const sameProduct = !lastData || lastData.props?.['productSlug'] === slug;
          return {
            props: {
              ...props,
              productSlug: slug,
              // The slug finds no product: it was deleted, or its key was changed where nothing recorded it.
              productId: resolved.productId || (sameProduct ? props.productId : '') || '',
              title: resolved.title,
              sku: resolved.sku,
              imageSrc: resolved.imageSrc,
              // Keep author price override when set; otherwise leave blank for B2B.
              price: priceOverride,
              ...link,
            },
          };
        } catch {
          return { props };
        }
      },
    } as ComponentConfig;
  }

  const productGrid = components['catalog.EmailProductGrid'];
  if (productGrid) {
    components['catalog.EmailProductGrid'] = {
      ...productGrid,
      fields: {
        ...productGrid.fields,
        productSlugs: createProductSlugsField(),
      },
      resolveData: async ({ props }) => {
        const slugs = Array.isArray(props.productSlugs)
          ? (props.productSlugs as string[]).filter((s) => typeof s === 'string' && s)
          : [];
        if (slugs.length === 0) {
          return { props: { ...props, productSlugs: [], items: [] } };
        }
        try {
          const items = await Promise.all(slugs.map((slug) => resolveProductForCard(slug)));
          return {
            props: {
              ...props,
              productSlugs: slugs,
              items: items.map((item) => ({
                productId: item.productId || storedProductId(props.items, item.productSlug),
                productSlug: item.productSlug,
                title: item.title,
                sku: item.sku,
                price: '',
                href: '',
                imageSrc: item.imageSrc,
              })),
            },
          };
        } catch {
          return { props };
        }
      },
    } as ComponentConfig;
  }

  const categoryGrid = components['catalog.EmailCategoryGrid'];
  if (categoryGrid) {
    components['catalog.EmailCategoryGrid'] = {
      ...categoryGrid,
      fields: {
        ...categoryGrid.fields,
        categorySlugs: createCategorySlugsField(),
      },
      resolveData: async ({ props }) => {
        const slugs = Array.isArray(props.categorySlugs)
          ? (props.categorySlugs as string[]).filter((s) => typeof s === 'string' && s)
          : [];
        if (slugs.length === 0) {
          return { props: { ...props, categorySlugs: [], items: [] } };
        }
        try {
          const items = await Promise.all(slugs.map((slug) => resolveCategoryForGrid(slug, language)));
          return {
            props: {
              ...props,
              categorySlugs: slugs,
              items: items.map((item) => ({ ...item, href: '' })),
            },
          };
        } catch {
          return { props };
        }
      },
    } as ComponentConfig;
  }

  return { ...base, components };
}

const INSERT_BLOCK = 'transactional_emails.EmailInsertBlock';
const INSERT_TEMPLATE = 'transactional_emails.EmailInsertTemplate';

function mergeEmbedSelects(
  base: Config,
  blockOptions: EmailEmbedCodeOption[] | undefined,
  templateOptions: EmailEmbedCodeOption[] | undefined,
): Config {
  const components: Record<string, ComponentConfig> = { ...(base.components ?? {}) };
  const insertBlock = components[INSERT_BLOCK];
  if (insertBlock && blockOptions) {
    components[INSERT_BLOCK] = {
      ...insertBlock,
      fields: {
        ...insertBlock.fields,
        code: { type: 'select', label: 'Block', options: [{ label: '—', value: '' }, ...blockOptions] },
      },
    } as ComponentConfig;
  }
  const insertTemplate = components[INSERT_TEMPLATE];
  if (insertTemplate && templateOptions) {
    components[INSERT_TEMPLATE] = {
      ...insertTemplate,
      fields: {
        ...insertTemplate.fields,
        code: { ...insertTemplate.fields?.code, type: 'select', options: [{ label: '—', value: '' }, ...templateOptions] },
      },
    } as ComponentConfig;
  }
  return { ...base, components };
}

/**
 * The rendered e-mail at a desktop or a narrow width. Exported for its test;
 * its copy is `core`'s, as every string of this shared builder is (issue #1463).
 */
export function EmailHtmlPreviewModal({
  open,
  html,
  onClose,
}: {
  open: boolean;
  html: string;
  onClose: () => void;
}): React.ReactElement | null {
  const t = useTranslation('core');
  const [width, setWidth] = useState<EmailPreviewWidth>(600);

  if (!open) return null;

  // Issue #1493 (CONTENT-03): the kit's dialog, above the fullscreen builder —
  // focus trapped, Escape closes it, focus returns to *Preview email*.
  return (
    <ModalDialog
      layer="overlay"
      title={t('pageBuilder.emailPreview.title')}
      onClose={onClose}
      widthClassName="max-w-4xl"
      footer={
        <Button type="button" variant="outline" onClick={onClose}>
          {t('pageBuilder.emailPreview.close')}
        </Button>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={width === 600 ? 'default' : 'outline'}
            size="sm"
            onClick={() => setWidth(600)}
            aria-pressed={width === 600}
          >
            <Monitor className="mr-1 h-4 w-4" aria-hidden="true" />
            {t('pageBuilder.emailPreview.desktop')}
          </Button>
          <Button
            type="button"
            variant={width === 320 ? 'default' : 'outline'}
            size="sm"
            onClick={() => setWidth(320)}
            aria-pressed={width === 320}
          >
            <Smartphone className="mr-1 h-4 w-4" aria-hidden="true" />
            {t('pageBuilder.emailPreview.narrow')}
          </Button>
        </div>
        <div className="overflow-auto rounded-md bg-muted/30 p-4">
          <iframe
            title={t('pageBuilder.emailPreview.frameTitle')}
            sandbox=""
            srcDoc={html}
            className="mx-auto block h-[min(65vh,640px)] border-0 bg-white shadow-sm"
            style={{ width, maxWidth: '100%', overflow: 'hidden' }}
            scrolling="auto"
          />
        </div>
      </div>
    </ModalDialog>
  );
}

export function buildPreviewHtml(
  data: Data,
  variables: EmailVariableItem[],
  logoUrl: string,
  extras: Record<string, unknown>,
  embedTrees?: EmailRenderEmbeds,
  previewLanguage?: string | null,
  blockRenderers: EmailBlockRenderers = {},
  builderContext: PageBuilderContext = 'email',
  /** The order labels in the edited language (issue #2457); absent, the built-in ones. */
  orderLabels?: PreviewOrderLabels,
  /** `EmailEditorPaneProps.fragment`. */
  fragment = false,
  /** The edited language's `core` bundle, for the default footer (issue #2520); empty, the built-in texts. */
  coreMessages: Readonly<Record<string, string>> = NO_PREVIEW_MESSAGES,
): string {
  const language = previewLanguage || 'en-US';
  const fromDescriptors = buildSampleVariableContext(
    variables.map((v) => ({ key: v.key, sampleValue: v.sampleValue ?? v.snippet })),
    {
      branding: { logoUrl: logoUrl || PREVIEW_PLACEHOLDER_LOGO, accentColor: '#1f2937' },
      ...extras,
    },
  );
  // Ensure order.items exists for Order summary even when not in the variable catalogue.
  const order = (fromDescriptors['order'] as Record<string, unknown> | undefined) ?? {};
  if (!Array.isArray(order['items'])) {
    order['items'] = DEFAULT_ORDER_ITEMS_SAMPLE;
    fromDescriptors['order'] = order;
  }
  // Always localize built-in order money lines for the active editor language —
  // catalogue sampleValue is English-only.
  order['summaryText'] = sampleOrderSummaryText(language, orderLabels?.totals);
  if (typeof order['discountsText'] !== 'string' || order['discountsText'] === '  none') {
    order['discountsText'] = sampleOrderDiscountsText(language, orderLabels?.totals);
  }
  fromDescriptors['order'] = order;
  if (
    builderContext === 'newsletter' &&
    (typeof fromDescriptors['unsubscribeUrl'] !== 'string' || !fromDescriptors['unsubscribeUrl'])
  ) {
    fromDescriptors['unsubscribeUrl'] = PREVIEW_UNSUBSCRIBE_URL;
  }
  const render = (content: PuckDataTree): string =>
    renderDirectives(
      renderEmailHtml(content, {
        document: true,
        language,
        blockRenderers,
        ...previewLayoutTexts(builderContext, language, coreMessages),
        ...(orderLabels ? { orderLabels: { summaryColumns: orderLabels.summaryColumns } } : {}),
        ...(embedTrees ? { embeds: withCatalogLinks(embedTrees, PREVIEW_LINKS) } : {}),
      }),
      fromDescriptors,
      { escape: true },
    );
  const content = withCatalogLinks((data ?? emptyData) as unknown as PuckDataTree, PREVIEW_LINKS);
  if (builderContext !== 'newsletter' || fragment) return render(content);
  return renderWithUnsubscribeLink(content, String(fromDescriptors['unsubscribeUrl']), render, { escape: true });
}

export function EmailEditorPane({
  data,
  onChange,
  onLoadNormalized,
  editorKey,
  builderContext = 'email',
  blockOptions,
  templateOptions,
  embeds: embedsProp,
  embedTrees: embedTreesProp,
  previewLanguage = null,
  salesChannelId = null,
  fragment = false,
  previewExtras = {},
  onSaveAsTemplate,
  onListTemplatesForApply,
  onResolveTemplateLayout,
  readOnly = false,
}: EmailEditorPaneProps): React.ReactElement {
  const { variables } = useEmailVariables();
  // `core`, not `cms` — the page-builder chrome this pane renders owns no module
  // knowledge and its copy ships in `_i18n`'s bundle (feature 091 P5a, R-1).
  const tChrome = useTranslation('core');
  const chrome = usePuckChrome('email');
  const plugins = useMemo(() => withPuckLegacySideBar([emailBuilderPlugin], chrome.sideBarLabel), [chrome.sideBarLabel]);
  const viewports = useMemo(() => chrome.nameViewports(EMAIL_VIEWPORTS), [chrome]);
  const [embeds, setEmbeds] = useState<EmailEmbeds>(embedsProp ?? { blocks: {}, templates: {} });
  const [embedTrees, setEmbedTrees] = useState<EmailRenderEmbeds>(
    embedTreesProp ?? { blocks: {}, templates: {} },
  );
  const [fullscreen, setFullscreen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [canvasEpoch, setCanvasEpoch] = useState(0);
  const [rowLayoutPickerForId, setRowLayoutPickerForId] = useState<string | null>(null);
  const [logoUrl, setLogoUrl] = useState('');
  const [descriptor, setDescriptor] = useState<CmsPageBuilderDescriptor | null>(null);
  /** `false` until the descriptor fetch has answered, either way. */
  const [descriptorSettled, setDescriptorSettled] = useState(false);
  const { t: translateInScope, language: adminLanguage } = useTranslationContext();
  /** Issue #2602 — the language the canvas names records in: the edited one, else the admin's. */
  const canvasLanguage = previewLanguage || adminLanguage;
  /**
   * Issue #2457 — the `core` bundle of the language being edited: the order
   * labels of the preview and the order blocks' canvas hints. `null` while it
   * loads, when the built-in labels stand in.
   */
  const previewCoreMessages = usePreviewCoreMessages(previewLanguage);
  const previewOrderLabels = useMemo(
    () => previewOrderLabelsFrom(previewCoreMessages),
    [previewCoreMessages],
  );
  /**
   * Issue #2557 — what the builder seeds into the e-mail (the read-more
   * summary) is read from the `core` bundle in the e-mail's language, any
   * enabled language; the built-in en/pl table answers until it has been read.
   */
  const contentIn = useTranslationIn('core', previewLanguage);
  const contentDefault = useMemo(
    () => (contentIn.ready ? contentDefaultsFromBundle(contentIn, previewLanguage) : undefined),
    [contentIn, previewLanguage],
  );
  /**
   * The e-mail renderers the present modules contribute (feature 141, contract
   * R4.3). `null` until the factories have settled, so a stored contributed
   * block is not shown as a missing-renderer placeholder while its chunk is
   * still on the way.
   */
  const blockContributions = useBlockContributions('email');
  const [contributed, setContributed] = useState<LoadedEmailBlockRenderers | null>(null);
  const [paletteEntries, setPaletteEntries] = useState<
    Awaited<ReturnType<typeof getPageBuilderColorPalette>>
  >([]);
  const knownRowIdsRef = useRef<Set<string>>(collectEmailRowIds(data ?? emptyData));
  const lastValidDataRef = useRef(data ?? emptyData);
  // A host mounts the pane before the document has arrived and hands it over
  // under a new `editorKey` (and again on a language switch). Puck remounts on
  // that key; what the pane knows about the document has to follow it in the
  // same render, before Puck reports anything — or the rows already in the
  // document read as new at the first change, and an action is judged against
  // the empty canvas.
  const seededKeyRef = useRef(editorKey);
  if (seededKeyRef.current !== editorKey) {
    seededKeyRef.current = editorKey;
    knownRowIdsRef.current = collectEmailRowIds(data ?? emptyData);
    lastValidDataRef.current = data ?? emptyData;
    if (rowLayoutPickerForId !== null) setRowLayoutPickerForId(null);
  }

  const canvasRef = useRef<HTMLDivElement>(null);
  useBlockedHistoryShortcuts(readOnly, canvasRef);

  const loadCompletion = useLoadCompletionFilter(`${editorKey}:${canvasEpoch}`);

  const applyCanvasData = (next: Data): void => {
    loadCompletion.markEdited();
    knownRowIdsRef.current = collectEmailRowIds(next);
    lastValidDataRef.current = next;
    onChange(next);
    setCanvasEpoch((n) => n + 1);
  };

  const handleEditorChange = useCallback(
    (next: Data) => {
      // Issue #3238 — a read-only pane reports nothing: there is nothing to save.
      if (readOnly) return;
      if (hasInvalidColumnPlacement(next)) {
        // Remount to last good tree — EmailColumn must stay inside EmailRow.
        setCanvasEpoch((n) => n + 1);
        return;
      }

      const nextRowIds = collectEmailRowIds(next);
      let newRowId: string | null = null;
      for (const id of nextRowIds) {
        if (!knownRowIdsRef.current.has(id)) {
          newRowId = id;
          break;
        }
      }
      knownRowIdsRef.current = nextRowIds;
      lastValidDataRef.current = next;
      if (onLoadNormalized && loadCompletion.isLoadCompletion()) {
        onLoadNormalized(next);
        return;
      }
      onChange(next);

      if (newRowId) {
        const rowId = newRowId;
        window.setTimeout(() => setRowLayoutPickerForId(rowId), 0);
      }
    },
    [onChange, onLoadNormalized, loadCompletion, readOnly],
  );

  const handlePuckAction = useCallback((action: PuckAction, appState: { data: Data; ui: { itemSelector?: unknown } }): PuckAction | false => {
    loadCompletion.noteAction(action);
    if (shouldRevertPuckAction(action, appState.data, lastValidDataRef.current)) {
      return false;
    }
    return action;
  }, [loadCompletion]);

  const applyRowLayout = useCallback(
    (rowId: string, presetId: EmailRowLayoutPresetId): void => {
      const row = findEmailRowById(lastValidDataRef.current, rowId);
      if (!row) {
        setRowLayoutPickerForId(null);
        return;
      }
      const nextProps = applyEmailRowLayoutPreset(row.props as unknown as EmailRowProps, presetId);
      const next = replaceEmailRowInData(lastValidDataRef.current, rowId, {
        type: 'transactional_emails.EmailRow',
        props: { ...nextProps, id: rowId },
      });
      lastValidDataRef.current = next;
      knownRowIdsRef.current = collectEmailRowIds(next);
      loadCompletion.markEdited();
      onChange(next);
      setCanvasEpoch((n) => n + 1);
      setRowLayoutPickerForId(null);
    },
    [onChange, loadCompletion],
  );

  useEffect(() => {
    if (embedsProp) setEmbeds(embedsProp);
  }, [embedsProp]);

  useEffect(() => {
    if (embedTreesProp) setEmbedTrees(embedTreesProp);
  }, [embedTreesProp]);

  useEffect(() => {
    let live = true;
    void getEmailBranding(salesChannelId)
      .then((b) => {
        if (live) setLogoUrl(toAbsoluteAssetUrl(b.logoUrl || ''));
      })
      .catch(() => {
        if (live) setLogoUrl('');
      });
    return () => {
      live = false;
    };
  }, [salesChannelId]);

  useEffect(() => {
    let live = true;
    void getPageBuilderColorPalette()
      .then((entries) => {
        if (live) setPaletteEntries(entries);
      })
      .catch(() => {
        if (live) setPaletteEntries([]);
      });
    return () => {
      live = false;
    };
  }, []);

  /**
   * The declared palette (feature 096, T305).
   *
   * A failure leaves `descriptor` null, which renders every block in Puck's
   * *Other* drawer rather than in its section — degraded and still usable,
   * which is the same answer the colour-palette fetch above gives. It is not a
   * `catch` hiding a capability's absence: the endpoint is `cms`', and an
   * operator who has switched `cms` off has not thereby switched off the e-mail
   * builder.
   */
  useEffect(() => {
    let live = true;
    void getPageBuilderDescriptor()
      .then((served) => {
        if (live) setDescriptor(served);
      })
      .catch(() => {
        if (live) setDescriptor(null);
      })
      .finally(() => {
        if (live) setDescriptorSettled(true);
      });
    return () => {
      live = false;
    };
  }, []);

  /** The descriptor's entries this pane's palette admits. */
  const declared = useMemo(
    () =>
      (descriptor?.components ?? []).filter((entry) =>
        contextAdmits(entry.contexts ?? ['cms'], builderContext),
      ),
    [descriptor, builderContext],
  );

  useEffect(() => {
    if (!descriptorSettled) return undefined;
    const bundled = defaultEmailBuilderConfig.components ?? {};
    const wanted = new Set(
      declared.map((entry) => entry.name).filter((name) => !Object.hasOwn(bundled, name)),
    );
    if (!blockContributions.some((contribution) => wanted.has(contribution.name))) {
      setContributed({ renderers: {}, owners: {} });
      return undefined;
    }
    let live = true;
    void loadEmailBlockRenderers(blockContributions, wanted, reportBlockContribution).then(
      (loaded) => {
        if (live) setContributed(loaded);
      },
    );
    return () => {
      live = false;
    };
  }, [descriptorSettled, declared, blockContributions]);

  /**
   * The block names the loaded document carries, as a stable key — the
   * document changes identity on every keystroke and the set of names it holds
   * almost never does (the CMS editor's reasoning, feature 096 T602).
   */
  const storedBlockNamesKey = useMemo(
    () => [...countComponentNames(data ?? emptyData).keys()].sort().join('\n'),
    [data],
  );

  useEffect(() => {
    if (!fullscreen) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  const composed = useMemo(() => {
    const withFields = withEditorFields(defaultEmailBuilderConfig, canvasLanguage);
    const withEmbeds = mergeEmbedSelects(withFields, blockOptions, templateOptions);
    const byContext = filterConfigByContext(withEmbeds, builderContext);
    // Feature 141 — every declared block the bundle does not draw: the renderer
    // its module contributes, or an editor built from its declared fields. The
    // sentence is the calling module's, since the pane owns no bundle.
    const previewScope = builderContext === 'newsletter' ? 'newsletter' : 'transactional_emails';
    const blocks = composeEmailBlocks({
      components: (byContext.components ?? {}) as Record<string, ComponentConfig>,
      declared,
      renderers: contributed?.renderers ?? {},
      owners: contributed?.owners ?? {},
      labelOf: (entry) => {
        if (!entry.labelKey) return undefined;
        const label = translateInScope(entry.ownerModule, entry.labelKey);
        return label === `${entry.ownerModule}.${entry.labelKey}` ? undefined : label;
      },
      previewSentence: translateInScope(previewScope, 'pageBuilder.blockPreview.unavailable'),
      language: previewLanguage || 'en-US',
      report: reportBlockContribution,
    });
    if (!blockOptions) delete blocks.components[INSERT_BLOCK];
    if (!templateOptions) delete blocks.components[INSERT_TEMPLATE];
    // Issue #3198 — a block's field labels in the admin's language.
    const components = withEmailFieldLabels(blocks.components, declared, translateInScope);
    // Feature 096, T302/T305 — the sections come from the modules that declared
    // them, merged and presence-filtered by the server, and are resolved for
    // `builderContext` through `contextAdmits`. That last part is what keeps the
    // **newsletter** palette sectioned: no block declares `newsletter`, the
    // newsletter palette *is* the e-mail palette, and the admission is the one
    // thing that says so (`contracts/block-definition.md` §4.1.1). The
    // `categories` map that used to sit in `@endora-commerce/email-components`
    // named `orders`' eight blocks and `catalog`'s three from a package neither
    // module owns.
    const sectioned: Config = {
      ...byContext,
      components,
      categories: buildPaletteCategories(
        descriptor?.components ?? [],
        descriptor?.categories ?? [],
        builderContext,
        {
          title: (section) => {
            const owner = section.ownerModule ?? 'transactional_emails';
            const resolved = translateInScope(owner, section.titleKey);
            return resolved === `${owner}.${section.titleKey}` ? section.key : resolved;
          },
          renderable: new Set(Object.keys(components)),
        },
      ),
    } as Config;
    const filtered = filterEmailPaletteByVariables(
      sectioned,
      variables.map((v) => v.key),
    );
    // FR-016 — a stored block nothing here can render (a switched-off module's)
    // is a visible, data-preserving placeholder rather than a node Puck keeps
    // and draws nothing for. After the palette, deliberately: it is not a block
    // anyone may insert. Held back until the contributions have settled, so a
    // contributed block is never shown as missing while its chunk loads.
    const degraded =
      contributed === null
        ? filtered
        : withMissingBlockPlaceholders(
            filtered,
            storedBlockNamesKey === '' ? [] : storedBlockNamesKey.split('\n'),
          );
    return { config: withRootNameLabel(degraded, chrome.rootNameLabel), blockRenderers: blocks.blockRenderers };
  }, [
    blockOptions,
    builderContext,
    canvasLanguage,
    chrome.rootNameLabel,
    contributed,
    declared,
    descriptor,
    previewLanguage,
    storedBlockNamesKey,
    templateOptions,
    translateInScope,
    variables,
  ]);
  // Issue #3034 — every resolver reports why it ran, so the canvas's own completion on load is
  // told from an edit.
  const config = useMemo(() => loadCompletion.wrapConfig(composed.config), [composed.config, loadCompletion]);

  const previewHtml = useMemo(
    () =>
      buildPreviewHtml(
        data ?? emptyData,
        variables,
        logoUrl,
        previewExtras,
        embedTrees,
        previewLanguage,
        composed.blockRenderers,
        builderContext,
        previewOrderLabels,
        fragment,
        previewCoreMessages ?? NO_PREVIEW_MESSAGES,
      ),
    [
      data,
      variables,
      logoUrl,
      previewExtras,
      embedTrees,
      previewLanguage,
      composed.blockRenderers,
      builderContext,
      previewOrderLabels,
      fragment,
      previewCoreMessages,
    ],
  );

  return (
    <PageBuilderColorPaletteProvider initialEntries={paletteEntries}>
      <div
        className={cn('space-y-3', fullscreen && 'fixed inset-0 z-50 flex flex-col overflow-auto bg-background p-4')}
      >
        <div
          className={cn(
            'overflow-hidden rounded-md border',
            fullscreen ? 'min-h-0 flex-1' : 'min-h-[560px]',
          )}
          style={{ ['--email-preview-width' as string]: `${CANVAS_WIDTH}px` }}
        >
          <EmailBrandingPreviewProvider value={{ logoUrl }}>
           <EmailPreviewMessagesProvider value={previewCoreMessages ?? NO_PREVIEW_MESSAGES}>
            <EmailEmbedsProvider value={embeds}>
             <EmailBlockRenderersProvider value={composed.blockRenderers}>
              <div ref={canvasRef} className="email-builder-pane" data-preview-width={CANVAS_WIDTH}>
                {/* Issue #1684 — what the builder seeds into the e-mail is in its language. */}
                <PageBuilderContentLocaleProvider locale={previewLanguage} contentDefault={contentDefault}>
                <Puck
                  key={`${editorKey}:${canvasEpoch}`}
                  config={config}
                  data={data ?? emptyData}
                  onChange={handleEditorChange}
                  onAction={handlePuckAction}
                  {...(readOnly ? { permissions: READ_ONLY_PERMISSIONS } : {})}
                  dictionary={chrome.dictionary}
                  plugins={plugins}
                  viewports={viewports}
                  ui={EMAIL_INITIAL_UI}
                  dnd={PUCK_LEGACY_DND}
                  overrides={{
                    // Issue #3238 — a read-only pane offers no blocks to add.
                    ...(readOnly ? { drawer: () => <></> } : {}),
                    drawerItem: ({
                      name,
                      children,
                    }: {
                      name: string;
                      children: ReactNode;
                    }) => (name === 'transactional_emails.EmailColumn' ? <></> : <>{children}</>),
                    actionBar: (props: {
                      label?: string;
                      children: ReactNode;
                      parentAction: ReactNode;
                    }) => <EmailBuilderActionBar {...props} readOnly={readOnly} />,
                    componentOverlay: (props: {
                      children: ReactNode;
                      hover: boolean;
                      isSelected: boolean;
                      componentId: string;
                      componentType: string;
                    }) => <PageBuilderOverlayBridge {...props} />,
                    headerActions: () => (
                      // Issue #1494 (CONTENT-11): one toolbar. Preview is this
                      // builder's own visible action; templates and Clear canvas
                      // sit in the shared "More" menu, Fullscreen last.
                      <PageBuilderHeaderActions
                        fullscreen={fullscreen}
                        onToggleFullscreen={(): void => setFullscreen((f) => !f)}
                        currentData={data ?? emptyData}
                        {...(readOnly ? {} : { onClearCanvas: (): void => applyCanvasData(emptyData) })}
                        {...(!readOnly && onSaveAsTemplate ? { onSaveAsTemplate } : {})}
                        {...(!readOnly && onListTemplatesForApply ? { onListTemplatesForApply } : {})}
                        {...(!readOnly && onResolveTemplateLayout
                          ? {
                              onApplyTemplate: async (templateId: string): Promise<void> => {
                                const next = await onResolveTemplateLayout(templateId);
                                applyCanvasData(structuredClone(next));
                              },
                            }
                          : {})}
                        extraActions={
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setPreviewOpen(true)}
                            title={tChrome('pageBuilder.emailPreview.title')}
                            aria-label={tChrome('pageBuilder.emailPreview.title')}
                          >
                            <Eye className="h-4 w-4" aria-hidden="true" />
                            <span className="cms-pb-header-actions__label">{tChrome('pageBuilder.emailPreview.title')}</span>
                          </Button>
                        }
                        t={tChrome}
                      />
                    ),
                  }}
                />
                </PageBuilderContentLocaleProvider>
              </div>
             </EmailBlockRenderersProvider>
            </EmailEmbedsProvider>
           </EmailPreviewMessagesProvider>
          </EmailBrandingPreviewProvider>
        </div>

        <EmailRowLayoutPicker
          open={rowLayoutPickerForId !== null}
          onOpenChange={(open): void => {
            if (!open) {
              if (rowLayoutPickerForId) {
                const row = findEmailRowById(lastValidDataRef.current, rowLayoutPickerForId);
                const cols = Array.isArray(row?.props.content) ? row.props.content : [];
                const hasColumns =
                  cols.length > 0 ||
                  Object.keys(lastValidDataRef.current.zones ?? {}).some((zone) =>
                    zone.startsWith(`${rowLayoutPickerForId}:`),
                  );
                // Zones may hold columns before props.content does — check zone length.
                const zoneCols =
                  lastValidDataRef.current.zones?.[`${rowLayoutPickerForId}:content`] ?? [];
                if (!hasColumns && (!Array.isArray(zoneCols) || zoneCols.length === 0)) {
                  applyRowLayout(rowLayoutPickerForId, '2');
                  return;
                }
              }
              setRowLayoutPickerForId(null);
            }
          }}
          onSelect={(presetId): void => {
            if (rowLayoutPickerForId) applyRowLayout(rowLayoutPickerForId, presetId);
            setRowLayoutPickerForId(null);
          }}
        />

        <EmailHtmlPreviewModal open={previewOpen} html={previewHtml} onClose={() => setPreviewOpen(false)} />
      </div>
    </PageBuilderColorPaletteProvider>
  );
}

export { previewNode };
