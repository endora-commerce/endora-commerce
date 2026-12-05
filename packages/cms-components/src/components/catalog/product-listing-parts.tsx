'use client';

import type { CSSProperties, ReactNode } from 'react';
import {
  createAspectRatioField,
  createColorField,
  normalizeResponsive,
  resolveResponsive,
  type BreakpointTier,
  type ResponsiveProp,
} from '@endora-commerce/page-builder-core';
import type {
  ProductCardTextLine,
  ProductCardVariant,
  ProductListingAdditions,
  ProductListingFooterAlign,
  SectionGap,
} from '../../schema/component-types.js';
import { gapField, gapPxField, hoverZoomField, sizeFieldWithDefault, sizePxField } from '../../fields/section-block-fields.js';
import { CORNER_RADIUS_FIELD } from '../../fields/shared-fields.js';
import { ratioToCss, sanitizeRatio } from '../../utils/aspect-ratio.js';
import { mediaRadiusPx } from '../../utils/media-radius.js';
import { CARD_READ_MORE_FIELDS, cardMoreIconOf, type CardMoreIconName } from '../card-more-icon.js';
import { gapCss, isDefaultSize, usesCustom } from '../section-parts.js';
import { lineHeightField, textStyleAttrs } from '../text-style.js';
import { textWeightCss, textWeightField } from '../typography.js';
import { BUTTON_SPEC_OBJECT_FIELDS, specAtTier } from '../Button.js';
import { ButtonView } from '../ButtonView.js';

/**
 * What `catalog.ProductGrid` and `catalog.ProductSlider` gain in feature 163
 * (`specs/163-page-builder-marketing-pages/` contracts/blocks.md, research
 * R-16, FR-027): the card style — today's three and `showcase` — the label of
 * a card's link, and a button below the listing. The header is the Carousel's
 * (`carousel/carousel-parts.tsx`).
 */

/** Feature 198: the image frame's ratio unset — today's square. */
const DEFAULT_PRODUCT_RATIO = '1:1';

export const PRODUCT_CARD_VARIANTS: readonly ProductCardVariant[] = ['default', 'compact', 'horizontal', 'showcase'];

export const PRODUCT_LISTING_CARD_FIELDS = {
  cardVariant: {
    type: 'select' as const,
    label: 'Card style',
    options: [
      { label: 'Default', value: 'default' },
      { label: 'Compact', value: 'compact' },
      { label: 'Horizontal', value: 'horizontal' },
      { label: 'Showcase (image, name, summary, link)', value: 'showcase' },
    ],
  },
  // T135: the line under each card's name; `default` keeps the card style's own.
  // T196: labelled by what each line shows (the summary is the description's first words).
  cardTextLine: {
    type: 'select' as const,
    label: 'Text under the product name',
    options: [
      { label: 'Card style default (SKU; summary on Showcase)', value: 'default' },
      { label: 'Short description (from the product description)', value: 'summary' },
      { label: 'SKU', value: 'sku' },
      { label: 'None', value: 'none' },
    ],
  },
  // Feature 198 (FR-008): the description's colour, offered where the card shows it.
  cardSummaryTone: {
    type: 'select' as const,
    label: 'Short description color',
    options: [
      { label: 'Muted', value: 'muted' },
      { label: 'Text color', value: 'text' },
    ],
  },
  // Feature 198 (FR-005): the name's size per breakpoint; its line height with a Custom px size only.
  cardTitleSize: sizeFieldWithDefault('Card title size'),
  cardTitleSizePx: sizePxField('Custom card title size (px)', 10, 80),
  cardTitleLineHeight: lineHeightField('Card title line height'),
  // T151: the weight of each card's name; Default keeps the card's own.
  cardTitleWeight: textWeightField('Card title weight'),
  // T168: the card's image box background (unset: the card style's own neutral) and a line under each card.
  cardImageBackground: createColorField({ label: 'Card image background' }),
  // Feature 198 (FR-001–004, FR-007): the post card's look (T189), under its names and labels.
  imageRatio: createAspectRatioField({ label: 'Image ratio', defaultRatio: DEFAULT_PRODUCT_RATIO, allowAuto: false }),
  cardRadius: CORNER_RADIUS_FIELD,
  hoverZoom: hoverZoomField(),
  cardPadding: gapField('Card padding'),
  cardPaddingPx: { ...gapPxField('Custom card padding (px)'), max: 80 },
  cardTextPadding: gapField('Text padding'),
  cardTextPaddingPx: { ...gapPxField('Custom text padding (px)'), max: 80 },
  cardDivider: {
    type: 'select' as const,
    label: 'Divider under each card',
    options: [
      { label: 'None', value: 'none' },
      { label: 'Line', value: 'line' },
    ],
  },
  cardDividerColor: createColorField({ label: 'Divider color' }),
  ctaLabel: { type: 'text' as const, label: 'Card link label' },
  // Feature 198 (FR-006): the showcase card link's icon, alignment and weight — the post card's fields.
  ...CARD_READ_MORE_FIELDS,
};

/** Whether the listing's cards show the short description (T135: `summary`, or the showcase's own line). */
function showsSummary(props: Pick<ProductListingAdditions, 'cardVariant' | 'cardTextLine'>): boolean {
  const line = props.cardTextLine;
  if (line === 'summary') return true;
  return (line === undefined || line === 'default') && props.cardVariant === 'showcase';
}

/**
 * T168: the divider's colour is offered once a line is chosen; R19B (T244) the
 * footer button's alignment once that button has a label. Feature 198
 * (FR-009): the link's options on the showcase style, the description's tone
 * where it shows, and the px and line-height fields with Custom only.
 */
export function withoutUnusedCardFields(
  fields: Record<string, unknown>,
  props: Pick<
    ProductListingAdditions,
    'cardDivider' | 'footerButton' | 'cardVariant' | 'cardTextLine' | 'cardTitleSize' | 'cardPadding' | 'cardTextPadding'
  >,
): Record<string, unknown> {
  if (props.cardDivider !== 'line') delete fields['cardDividerColor'];
  const label = props.footerButton?.label;
  if (typeof label !== 'string' || label.trim() === '') delete fields['footerButtonAlign'];
  if (props.cardVariant !== 'showcase') {
    for (const key of Object.keys(CARD_READ_MORE_FIELDS)) delete fields[key];
  }
  if (!showsSummary(props)) delete fields['cardSummaryTone'];
  if (!usesCustom(props.cardTitleSize)) {
    delete fields['cardTitleSizePx'];
    delete fields['cardTitleLineHeight'];
  }
  if (!usesCustom(props.cardPadding)) delete fields['cardPaddingPx'];
  if (!usesCustom(props.cardTextPadding)) delete fields['cardTextPaddingPx'];
  return fields;
}

// ── Feature 198: the card's look, on the listing's root ──────────────

const TIERS: readonly BreakpointTier[] = ['mobile', 'tablet', 'desktop'];
const TIER_SUFFIX: Record<BreakpointTier, string> = { mobile: '', tablet: '-md', desktop: '-lg' };

type Spacing = SectionGap | ResponsiveProp<SectionGap> | undefined;

/** Whether a tier holds a value, its own or one inherited from below. */
function tierSet(value: unknown, tier: BreakpointTier): boolean {
  const at = resolveResponsive<unknown>(value, tier, undefined);
  return at !== undefined && at !== null && at !== '';
}

/** A spacing option's custom properties: one per tier that holds a value (`-md`/`-lg` published), none elsewhere. */
function spacingVars(name: string, value: Spacing, px: number | ResponsiveProp<number> | undefined, tier: BreakpointTier | null): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const t of tier === null ? TIERS : [tier]) {
    if (tierSet(value, t)) vars[`--${name}${tier === null ? TIER_SUFFIX[t] : ''}`] = gapCss(value, px, 0, t);
  }
  return vars;
}

/** The image ratio, kept only where it is an aspect token (never `auto`), or `undefined`. */
function imageRatioOf(value: unknown): string | ResponsiveProp<string> | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' && typeof value !== 'object') return undefined;
  return sanitizeRatio(value as string | ResponsiveProp<string>, undefined, false);
}

export interface ProductListingLook {
  classes: string[];
  vars: Record<string, string>;
}

/**
 * Feature 198 (research D-1): the classes and custom properties a product
 * listing writes on its root for its cards' look — the post card's mechanism
 * (`latestPostsLook`). Published (`tier` `null`), a value per breakpoint is
 * written per tier and read from 768 / 1024 px up; in the editor, the previewed
 * tier's only. Nothing chosen writes nothing.
 */
export function productListingLook(props: ProductListingAdditions, tier: BreakpointTier | null): ProductListingLook {
  const classes: string[] = [];
  const vars: Record<string, string> = {};

  const radius = mediaRadiusPx(props.cardRadius);
  if (radius !== null) {
    classes.push('cmsc-pb-product-listing--radius');
    vars['--cmsc-product-card-radius'] = radius;
  }

  const ratio = imageRatioOf(props.imageRatio);
  if (ratio !== undefined) {
    classes.push('cmsc-pb-product-listing--ratio');
    if (tier !== null) {
      vars['--cmsc-product-ratio'] = ratioToCss(resolveResponsive<string>(ratio, tier, DEFAULT_PRODUCT_RATIO));
    } else {
      const responsive = normalizeResponsive<string>(ratio, DEFAULT_PRODUCT_RATIO);
      const tablet = responsive.tablet ?? responsive.base;
      const desktop = responsive.desktop ?? tablet;
      vars['--cmsc-product-ratio'] = ratioToCss(responsive.base);
      vars['--cmsc-product-ratio-md'] = ratioToCss(tablet);
      vars['--cmsc-product-ratio-lg'] = ratioToCss(desktop);
    }
  }

  if (props.hoverZoom === true) classes.push('cmsc-pb-product-listing--zoom');

  const cardPad = spacingVars('cmsc-product-card-pad', props.cardPadding, props.cardPaddingPx, tier);
  if (Object.keys(cardPad).length > 0) {
    classes.push('cmsc-pb-product-listing--card-pad');
    Object.assign(vars, cardPad);
  }
  const textPad = spacingVars('cmsc-product-text-pad', props.cardTextPadding, props.cardTextPaddingPx, tier);
  if (Object.keys(textPad).length > 0) {
    classes.push('cmsc-pb-product-listing--text-pad');
    Object.assign(vars, textPad);
  }

  if (props.readMoreAlign === 'end') classes.push('cmsc-pb-product-listing--more-end');
  if (props.cardSummaryTone === 'text') classes.push('cmsc-pb-product-listing--summary-text');
  return { classes, vars };
}

/** The listing root's `className` and `style` for its look; nothing when nothing is chosen. */
export function productListingRootProps(look: ProductListingLook): { className?: string; style?: CSSProperties } {
  if (look.classes.length === 0 && Object.keys(look.vars).length === 0) return {};
  return {
    className: ['cmsc-pb-product-listing', ...look.classes].join(' '),
    ...(Object.keys(look.vars).length > 0 ? { style: look.vars as CSSProperties } : {}),
  };
}

const FOOTER_ALIGNS: readonly ProductListingFooterAlign[] = ['start', 'center', 'end'];

export const PRODUCT_LISTING_FOOTER_FIELDS = {
  footerButton: { type: 'object' as const, label: 'Button below the products', objectFields: BUTTON_SPEC_OBJECT_FIELDS },
  // R19B (T244): the button's alignment; Left is today's.
  footerButtonAlign: {
    type: 'select' as const,
    label: 'Button alignment',
    options: [
      { label: 'Left', value: 'start' },
      { label: 'Center', value: 'center' },
      { label: 'Right', value: 'end' },
    ],
  },
};

/** The card style a listing renders: the stored one, else the listing's own default. */
export function listingCardVariant(props: ProductListingAdditions, fallback: ProductCardVariant): ProductCardVariant {
  const stored = props.cardVariant;
  return stored && PRODUCT_CARD_VARIANTS.includes(stored) && stored !== 'default' ? stored : fallback;
}

const CARD_TEXT_LINES: readonly ProductCardTextLine[] = ['default', 'summary', 'sku', 'none'];

/** The line under each card's name, when the listing chose one other than the card style's own (T135). */
export function listingCardTextLine(props: ProductListingAdditions): { textLine?: ProductCardTextLine } {
  const stored = props.cardTextLine;
  return stored && CARD_TEXT_LINES.includes(stored) && stored !== 'default' ? { textLine: stored } : {};
}

/** The weight of each card's name, when the listing chose one (T151). */
export function listingCardTitleWeight(props: ProductListingAdditions): { nameWeight?: number } {
  const weight = textWeightCss(props.cardTitleWeight);
  return weight !== undefined ? { nameWeight: weight } : {};
}

/** T168: the card's image box background and the line under it, when the listing chose them. */
export function listingCardLook(props: ProductListingAdditions): { imageBackground?: string; divider?: 'line'; dividerColor?: string } {
  const background = props.cardImageBackground?.trim() ?? '';
  const lined = props.cardDivider === 'line';
  const color = lined ? (props.cardDividerColor?.trim() ?? '') : '';
  return {
    ...(background ? { imageBackground: background } : {}),
    ...(lined ? { divider: 'line' as const } : {}),
    ...(color ? { dividerColor: color } : {}),
  };
}

/** Feature 198: the name's look with nothing chosen — the card's own. */
const NAME_TODAY = { size: 'inherit', weight: '600', lineHeight: 'inherit' } as const;

/**
 * Feature 198 (FR-005): the name's size per breakpoint, its line height (Custom
 * px only) and its weight, as one text style — only when a size is chosen;
 * otherwise the card keeps today's weight-only path (`listingCardTitleWeight`).
 */
export function listingCardNameLook(
  props: ProductListingAdditions,
  tier: BreakpointTier | null,
): { nameLook?: { classes: string[]; style: Record<string, string> } } {
  if (isDefaultSize(props.cardTitleSize)) return {};
  const look = textStyleAttrs(
    { size: props.cardTitleSize, sizePx: props.cardTitleSizePx, weight: props.cardTitleWeight, lineHeight: props.cardTitleLineHeight },
    tier,
    NAME_TODAY,
  );
  return look.classes.length > 0 || Object.keys(look.style).length > 0 ? { nameLook: look } : {};
}

/** Feature 198 (FR-006): the showcase link's icon and weight, when chosen. */
export function listingCardMore(props: ProductListingAdditions): { moreIcon?: CardMoreIconName; moreWeight?: number } {
  const icon = cardMoreIconOf(props.readMoreIcon);
  const weight = textWeightCss(props.readMoreWeight);
  return { ...(icon ? { moreIcon: icon } : {}), ...(weight !== undefined ? { moreWeight: weight } : {}) };
}

/** The card's link label, when one is set. */
export function listingCtaLabel(props: ProductListingAdditions): { ctaLabel?: string } {
  const label = props.ctaLabel?.trim() ?? '';
  return label ? { ctaLabel: label } : {};
}

/** The button below the listing; nothing without a label. */
export function ProductListingFooter({
  props,
  tier,
}: {
  props: ProductListingAdditions;
  tier: BreakpointTier | null;
}): ReactNode {
  const button = props.footerButton;
  if (!button || !button.label?.trim()) return null;
  // R19B (T244): centred or at the end; the start (unset) is today's.
  const align = FOOTER_ALIGNS.includes(props.footerButtonAlign as ProductListingFooterAlign) ? props.footerButtonAlign : 'start';
  return (
    <div className={`cmsc-pb-product-listing__footer cmsc-pb-actions${align !== 'start' ? ` cmsc-pb-product-listing__footer--${align}` : ''}`}>
      <ButtonView button={tier !== null ? specAtTier(button, tier) : button} />
    </div>
  );
}
