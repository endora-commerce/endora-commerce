import type { CheckoutSection } from './sections/contract';

/**
 * Checkout sections **this shop** adds, and the template's own it removes.
 *
 * This file is yours. It is written empty by the scaffold and nothing
 * regenerates it.
 *
 * Use it for a part of the checkout one of your modules owns — typically an
 * overlay module whose `order.place` hook takes what the buyer enters. Name the
 * section `<moduleId>.<localName>`: the module decides whether the section is
 * there at all, and the value `extension` answers reaches that module's hook as
 * `extensions[<moduleId>][<localName>]`:
 *
 * ```tsx
 * import { defineCheckoutSection } from './sections/contract';
 *
 * export const localSections: readonly CheckoutSection[] = [
 *   defineCheckoutSection({
 *     id: 'my_overlay.deliveryNote',
 *     order: 50,
 *     fields: ['myOverlayDeliveryNote'],
 *     load: async () => ({}),
 *     render: (_loaded, { t }) => (
 *       <label>
 *         {t('myOverlay.deliveryNote')}
 *         <input name="myOverlayDeliveryNote" maxLength={200} />
 *       </label>
 *     ),
 *     extension: (fields) => fields.get('myOverlayDeliveryNote') || undefined,
 *     refusals: { MY_OVERLAY_NOTE_REFUSED: 'myOverlay.noteRefused' },
 *   }),
 * ];
 * ```
 *
 * The contract is `./sections/contract.ts`. In short: sections render in
 * `order`, then `id`, between the customer note and the order review, template
 * and shop sections in one sort (the review-request consent is `100`). A section
 * whose module is off is not there at all; one that fails renders nothing and
 * never stops the checkout. Only the module's own hook can refuse an order, so a
 * section you must not lose enforces itself there — a module that is absent
 * enforces nothing. What its fields held is not kept after a refused order.
 *
 * To remove a section the template ships, list its id in `hiddenSections`.
 */
export const localSections: readonly CheckoutSection[] = [];

/** Ids of template sections this shop does not show, e.g. `'product_reviews.requestConsent'`. */
export const hiddenSections: readonly string[] = [];
