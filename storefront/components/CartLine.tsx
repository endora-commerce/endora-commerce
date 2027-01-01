import type { ReactNode } from 'react';
import type { DisplayMode } from '@endora-commerce/contracts';
import { grossUnitPriceFromNet, moneyByModeWithGross } from '../lib/i18n/money';
import { tForLocale } from '../lib/i18n/messages';
import {
  belowMinimumText,
  cartLineFixQuantity,
  cartLineFloor,
  cartLineUnavailableText,
  isShortOfStock,
  type CartLineBelowMinimum,
  type CartLineEditError,
} from '../lib/cartMinimum';
import { formatCount } from '../lib/orderMinimum';
import { toAbsoluteAssetUrl } from '../lib/asset-url';
import { LocalizedAnchor } from '../lib/i18n/localized-link';
import {
  CartLineQuantity,
  CartLineQuantityStatus,
  type CartQuantitySaveResult,
} from './CartQuantityAutosave';

/**
 * CartLine — Industria-themed cart row (feature 027 US1).
 *
 * Matches the layout from
 * `specs/b2b-platform-storefront-ui/project/industria-views-checkout.jsx`
 * (checkout step 0 — the cart): a 6-column grid
 *   [media | name+sku | qty stepper | unit price | line total | remove]
 * with a per-line `<form>` for each mutation so SSR / no-JS still works.
 *
 * The quantity stepper is `CartLineQuantity` (issue #1252): with JS off it is a plain form whose
 * Enter and "−" / "+" post `updateAction`; with JS on, under the cart page's
 * `CartQuantityAutosave`, a typed quantity saves itself after a short pause, on blur and on Enter
 * through `saveQuantityAction`, and the page's other actions wait for it.
 */

export interface CartLineViewModel {
  id: string;
  productId: string;
  variantId: string | null;
  quantity: number;
  unitPrice: { amount: number; currency: string };
  lineTotal: { amount: number; currency: string };
  /**
   * Issue #436 — the line's VAT rate (a fraction) and its own gross, as the
   * cart read answers them. Without them the line shows its net, tagged net.
   */
  taxRate?: number | null;
  lineGross?: { amount: number; currency: string } | null;
  unavailable?: boolean;
  unavailableReason?:
    | 'out_of_stock'
    | 'insufficient_stock'
    | 'not_purchasable'
    | 'no_price_in_customer_list'
    | 'variant_required'
    | 'variant_unavailable'
    | 'no_variants'
    | 'awaiting_seller'
    | null;
  /** On `insufficient_stock`, where the shop shows exact stock numbers: how many pieces can be ordered. */
  orderableQuantity?: number;
  /** Resolved + display-ready name; the parent looked it up. */
  productName: string;
  /** Optional SKU surfaced above the name: the variant's, or the product's without a variant. */
  sku?: string | null;
  /** Issue #3558 — "Colour: Red · Size: M", under the name. */
  variantLabel?: string | null;
  /** The variant the link to the product page opens. */
  variantSku?: string | null;
  /** Optional PDP slug — when set the name links back to the product card. */
  productSlug?: string | null;
  /** Issue #3799 — the product's picture; without one the line shows a placeholder. */
  thumbnailUrl?: string | null;
  /** Feature 043 — set when the line was added as a packaging unit. */
  packagingUnitName?: string | null;
  /** Feature 155 — the product's current pieces minimum (`null` = none). */
  minOrderQuantity?: number | null;
  /** Feature 155 — the server's verdict: this line is below a minimum and not exempt. */
  belowMinimum?: CartLineBelowMinimum | null;
}

interface CartLineProps {
  line: CartLineViewModel;
  updateAction: (formData: FormData) => Promise<void>;
  /**
   * Issue #1252 — saves a typed quantity without leaving the page (the JS path). Absent, the
   * stepper is the plain form and only Enter / "−" / "+" post it.
   */
  saveQuantityAction?: (typed: string) => Promise<CartQuantitySaveResult>;
  removeAction: (formData: FormData) => Promise<void>;
  saveToListAction: (formData: FormData) => Promise<void>;
  /** Active Sales Channel display locale (e.g. `pl-PL`). */
  locale?: string;
  /** Settings-resolved price display mode — drives net/gross rendering so the
   *  cart matches the PDP and product cards. Defaults to `net_only`. */
  displayMode?: DisplayMode;
  /**
   * U4 — the server refused this line's last quantity edit: its sentence (in the request's
   * language) shown beside the field, and the value the buyer typed kept in it.
   */
  editError?: CartLineEditError | null;
  /**
   * `specs/170-organization-roles/` (FR-030, FR-057) — `false` for a signed-in member whose role
   * lacks `carts.create`: the quantity is shown as text and no line can be changed or removed.
   * The page states why once, above the lines. Defaults to `true` (a guest always edits, PR-4).
   */
  editable?: boolean;
  /** FR-047 — `false` for a member whose role lacks `shopping_lists.create`. Defaults to `true`. */
  canSaveToList?: boolean;
  strings: {
    qtyLabel: string;
    unitPriceLabel: string;
    lineTotalLabel: string;
    removeLabel: string;
    saveToListLabel: string;
    updateLabel?: string;
    netSuffix: string;
    grossSuffix: string;
    unavailable: {
      out_of_stock: string;
      not_purchasable: string;
      no_price_in_customer_list: string;
      variant_required: string;
      variant_unavailable: string;
      no_variants: string;
      awaiting_seller: string;
    };
  };
}

export function CartLine({
  line,
  updateAction,
  saveQuantityAction,
  removeAction,
  saveToListAction,
  locale,
  displayMode = 'net_only',
  editError = null,
  editable = true,
  canSaveToList = true,
  strings,
}: CartLineProps): ReactNode {
  const suffixFor = (kind: 'net' | 'gross' | null): string =>
    kind === 'net' ? strings.netSuffix : kind === 'gross' ? strings.grossSuffix : '';
  // `unitPrice`: the line's unit price, shown with its significant places, up to
  // four; the line total is an amount and shows two (owner ruling of 2026-10-25).
  // Issue #436 — the gross at the line's own rate: the unit price's derived from
  // it, the line's the backend's own rounding of it; never a flat rate.
  const taxRate = line.taxRate ?? null;
  const renderPrice = (m: { amount: number; currency: string }, unitPrice = false): ReactNode => {
    const gross = unitPrice
      ? grossUnitPriceFromNet(m.amount, taxRate)
      : (line.lineGross?.amount ?? null);
    const priced = moneyByModeWithGross(m, gross, displayMode, locale, { unitPrice });
    return (
      <>
        <span>
          {priced.primary}
          {priced.primaryKind ? (
            <span className="ml-[3px] text-[10px] font-normal text-muted">{suffixFor(priced.primaryKind)}</span>
          ) : null}
        </span>
        {priced.secondary ? (
          <span className="block text-[11px] font-normal text-muted">
            {priced.secondary}
            <span className="ml-[3px] text-[10px]">{suffixFor(priced.secondaryKind)}</span>
          </span>
        ) : null}
      </>
    );
  };
  const activeLocale = locale ?? 'en-US';
  const unavailableLabel =
    line.unavailable && line.unavailableReason
      ? line.unavailableReason === 'insufficient_stock'
        ? cartLineUnavailableText(line, activeLocale)
        : strings.unavailable[line.unavailableReason]
      : null;
  const stockShort = line.unavailable === true && isShortOfStock(line);
  // Feature 155 (FR-037) — the product record is gone: nothing about the line can be
  // changed or kept, so the only action left is to remove it.
  // Issue #3558 — nor about a line whose product needs a variant it does not have: the buyer
  // chooses one on the product page, which adds a new line, and removes this one.
  const needsVariant =
    line.unavailable === true &&
    (line.unavailableReason === 'variant_required' || line.unavailableReason === 'variant_unavailable');
  // On a line priced by a quote it is the seller who sets the variant, and a product with no
  // variants left has none to choose, so nothing is offered here.
  const gone =
    needsVariant ||
    (line.unavailable === true &&
      (line.unavailableReason === 'not_purchasable' ||
        line.unavailableReason === 'no_variants' ||
        line.unavailableReason === 'awaiting_seller'));
  // Feature 155 (FR-013) — the server's below-minimum verdict, worded beside the name.
  const belowText = gone ? null : belowMinimumText(line, activeLocale);
  const belowId = `cart-line-${line.id}-minimum`;
  const floor = cartLineFloor(line);
  const fixQuantity = gone ? null : cartLineFixQuantity(line);
  // U4 — the product's minimum, stated under the stepper so a disabled "−" at the floor says
  // why. The product's minimum, not the floor: a quote-exempt line floors at its own quantity.
  const minimumHint =
    typeof line.minOrderQuantity === 'number' && line.minOrderQuantity > 1
      ? tForLocale(activeLocale)('cart.line.minimumHint').replace(
          '{count}',
          formatCount(line.minOrderQuantity, activeLocale),
        )
      : null;
  const floorId = `cart-line-${line.id}-floor`;
  const qtyErrorId = `cart-line-${line.id}-qty-error`;
  return (
    <div
      className={`cart-line grid grid-cols-[56px_1fr_130px_110px_130px_28px] items-center gap-[14px] border-b border-line px-[22px] py-[14px] last:border-b-0${
        line.unavailable && !stockShort ? ' opacity-60' : ''
      }`}
    >
      <div
        className="grid h-[56px] w-[56px] place-items-center overflow-hidden rounded-sm bg-surface-alt text-line-strong [&_svg]:h-[60%] [&_svg]:w-[60%] max-[720px]:[grid-area:media]"
        aria-hidden="true"
      >
        {line.thumbnailUrl ? (
          // Decorative: the product's name is beside it.
          <img src={toAbsoluteAssetUrl(line.thumbnailUrl)} alt="" width={56} height={56} loading="lazy" className="h-full w-full object-contain" />
        ) : (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="6" width="18" height="13" rx="2" />
            <path d="M3 10h18" />
            <path d="M8 6V4h8v2" />
          </svg>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-[2px] max-[720px]:[grid-area:body]">
        {line.sku ? (
          <span className="truncate font-mono text-[11px] uppercase text-muted">{line.sku}</span>
        ) : null}
        {line.productSlug ? (
          <LocalizedAnchor
            href={`/p/${encodeURIComponent(line.productSlug)}${line.variantSku ? `?variant=${encodeURIComponent(line.variantSku)}` : ''}`}
            className="line-clamp-2 text-[14px] font-semibold leading-[1.3] text-fg no-underline hover:underline"
          >
            {line.productName}
          </LocalizedAnchor>
        ) : (
          <span className="line-clamp-2 text-[14px] font-semibold leading-[1.3] text-fg">
            {line.productName}
          </span>
        )}
        {line.variantLabel ? (
          <span className="text-[12px] text-fg-soft [overflow-wrap:anywhere]">{line.variantLabel}</span>
        ) : null}
        {unavailableLabel ? (
          <span className={`mt-[2px] text-[11px] ${gone || stockShort ? 'font-semibold text-bad' : 'text-muted'}`}>
            {unavailableLabel}
          </span>
        ) : null}
        {needsVariant && line.productSlug ? (
          <LocalizedAnchor
            href={`/p/${encodeURIComponent(line.productSlug)}#variants`}
            className="mt-[2px] w-fit text-[12px] font-medium text-accent-text underline underline-offset-2"
          >
            {tForLocale(activeLocale)('commerce.cart.line.unavailable.chooseVariant')}
          </LocalizedAnchor>
        ) : null}
        {belowText ? (
          <div className="mt-[2px] flex flex-wrap items-center gap-x-2 gap-y-1">
            <span id={belowId} className="inline-flex items-center gap-1 text-[12px] font-semibold text-warn">
              <svg
                viewBox="0 0 24 24"
                width={13}
                height={13}
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
                <path d="M12 9v4" />
                <path d="M12 17h.01" />
              </svg>
              {belowText}
            </span>
            {fixQuantity !== null && editable ? (
              // Its own form: the stepper's input holds a value below its `min`, and a form
              // with an invalid control refuses every native submit.
              <form action={updateAction}>
                <input type="hidden" name="itemId" value={line.id} />
                <button
                  type="submit"
                  name="quantity"
                  value={fixQuantity}
                  formNoValidate
                  aria-describedby={belowId}
                  className="cursor-pointer rounded-sm border border-line bg-surface px-[8px] py-[2px] text-[12px] font-medium text-fg hover:border-line-strong hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-[720px]:min-h-[44px]"
                >
                  {tForLocale(activeLocale)('cart.line.setToMinimum').replace(
                    '{count}',
                    String(fixQuantity),
                  )}
                </button>
              </form>
            ) : null}
          </div>
        ) : null}
        {gone || !editable ? null : (
          // U4 — the refused edit's sentence, and (issue #1252) the saving / saved state of a
          // typed quantity. Mounted empty on every line so the polite live region exists before
          // it carries text (WCAG 4.1.3); the input points at it when it holds a refusal.
          <CartLineQuantityStatus itemId={line.id} id={qtyErrorId} serverMessage={editError?.message ?? null} />
        )}
        {gone || !canSaveToList ? null : (
          <form action={saveToListAction} className="mt-1">
            <input type="hidden" name="itemId" value={line.id} />
            <button
              type="submit"
              className="cursor-pointer border-0 bg-transparent p-0 text-[11px] text-muted underline underline-offset-2"
            >
              {strings.saveToListLabel}
            </button>
          </form>
        )}
      </div>

      {gone ? (
        <span className="max-[720px]:[grid-area:stepper]" aria-hidden="true" />
      ) : !editable ? (
        // A read-only line still says how many it holds: the number, without a control.
        <span className="font-mono text-[13px] text-fg max-[720px]:[grid-area:stepper]">
          <span className="sr-only">{strings.qtyLabel}: </span>
          {line.quantity}
        </span>
      ) : (
        <CartLineQuantity
          itemId={line.id}
          quantity={line.quantity}
          floor={floor}
          initialValue={editError?.typed ?? String(line.quantity)}
          initialRefused={editError !== null}
          updateAction={updateAction}
          saveQuantity={saveQuantityAction}
          qtyLabel={strings.qtyLabel}
          belowId={belowText ? belowId : null}
          statusId={qtyErrorId}
          serverError={editError !== null}
          minimumHint={minimumHint}
          floorId={floorId}
        />
      )}

      <span
        className="text-right font-mono text-[13px] text-fg-soft max-[720px]:[grid-area:unit]"
        aria-label={strings.unitPriceLabel}
      >
        {renderPrice(line.unitPrice, true)}
      </span>

      <span
        className="text-right font-mono text-[14px] font-semibold text-fg max-[720px]:[grid-area:total]"
        aria-label={strings.lineTotalLabel}
      >
        {renderPrice(line.lineTotal)}
      </span>

      {editable ? (
        <form action={removeAction} className="max-[720px]:justify-self-start max-[720px]:[grid-area:actions]">
          <input type="hidden" name="itemId" value={line.id} />
          <button
            type="submit"
            className="grid h-[28px] w-[28px] cursor-pointer place-items-center rounded-sm border border-transparent bg-transparent text-muted transition hover:bg-surface-alt hover:text-bad"
            aria-label={strings.removeLabel}
            title={strings.removeLabel}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
              <path d="M10 11v6" />
              <path d="M14 11v6" />
              <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
            </svg>
          </button>
        </form>
      ) : (
        <span className="max-[720px]:[grid-area:actions]" aria-hidden="true" />
      )}
    </div>
  );
}
