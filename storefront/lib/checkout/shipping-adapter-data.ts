/**
 * The checkout's carrier-neutral `shippingAdapterData` seam.
 *
 * `placeOrder` accepts `shippingAdapterData?: Record<string, unknown>` (the free
 * contract, `packages/contracts/src/orders.ts`), and the free `orders` module
 * persists it on the order. What a *carrier* contributes to it is the carrier's
 * business — a parcel locker, a service point, a delivery window — so the free
 * storefront reads it by a field-name convention instead of by naming a vendor:
 *
 *     <input type="hidden" name="shippingAdapterData.targetPoint" … />
 *
 * Any `shippingAdapterData.<key>` field on the checkout form becomes `<key>` in
 * the payload. That is the seam a shipping renderer copied in from the paid
 * repository writes to (`specs/134-paid-module-extraction/`, ruling O-1(b)), and
 * it is the far side of `lib/shipping-renderers/registry.tsx`'s renderer key.
 *
 * `ensureShippingAdapterDataOnFormData` exists because a picker may render its
 * hidden input outside the `<form>` element — a map panel in a portal, say — so
 * React's `FormData` snapshot would not carry it. The DOM read is kept in one
 * three-line wrapper and the decisions are in `mergeShippingAdapterDataInputs`,
 * which is pure: this suite is SSR-only, with no jsdom.
 */

/** Field-name prefix a carrier renderer uses to contribute adapter data. */
export const SHIPPING_ADAPTER_DATA_PREFIX = 'shippingAdapterData.';

/** One `name`/`value` pair read off the checkout form's DOM. */
export interface ShippingAdapterDataInput {
  name: string;
  value: string;
}

/**
 * Copy adapter-data inputs onto FormData, without overwriting what the form
 * already submitted — the submitted value is the one the buyer saw.
 */
export function mergeShippingAdapterDataInputs(
  formData: FormData,
  inputs: readonly ShippingAdapterDataInput[],
): void {
  for (const input of inputs) {
    if (!input.name.startsWith(SHIPPING_ADAPTER_DATA_PREFIX)) continue;
    const value = input.value.trim();
    if (!value) continue;
    if (String(formData.get(input.name) ?? '').trim()) continue;
    formData.set(input.name, value);
  }
}

/**
 * Re-apply adapter-data inputs from the document before a Server Action runs.
 * A no-op on the server, where there is no document to read.
 */
export function ensureShippingAdapterDataOnFormData(formData: FormData): void {
  if (typeof document === 'undefined') return;
  const inputs = [
    ...document.querySelectorAll<HTMLInputElement>(
      `input[name^="${SHIPPING_ADAPTER_DATA_PREFIX}"]`,
    ),
  ].map((input) => ({ name: input.name, value: input.value }));
  mergeShippingAdapterDataInputs(formData, inputs);
}

/**
 * Extract the optional `shippingAdapterData` payload from checkout FormData. A field written more
 * than once takes its **first non-empty** value: a carrier's picker writes its fields first in the
 * form, so a choice made there wins over any later field of the same name (issue #3642).
 */
export function shippingAdapterDataFromFormData(
  formData: FormData,
  prefix: string = SHIPPING_ADAPTER_DATA_PREFIX,
): Record<string, string> | undefined {
  const data: Record<string, string> = {};
  for (const [field, raw] of formData.entries()) {
    if (!field.startsWith(prefix)) continue;
    const key = field.slice(prefix.length).trim();
    if (!key || key in data) continue;
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value) continue;
    data[key] = value;
  }
  return Object.keys(data).length > 0 ? data : undefined;
}

/**
 * Issue #3642 — the prefix of the fields checkout renders for a pickup point and adapter data kept
 * after a refused order (`kept.deliveryMethodId`, `kept.deliveryPointId`,
 * `kept.shippingAdapterData.targetPoint`, …). Their own names, never a carrier's: a kept value
 * only fills what the carrier's picker left empty, and only for the delivery method it was kept
 * for.
 */
export const KEPT_FIELD_PREFIX = 'kept.';

/** The pickup point as placement takes it. */
export interface DeliveryPointFields {
  provider: string;
  pointId: string;
  label?: string;
  address?: string;
}

/**
 * The pickup point and the adapter data the checkout form sends for the selected delivery method.
 *
 * The carrier's own fields come first, each at its first non-empty value; a point counts only when
 * it names the selected method. What a refused order kept is used only where the carrier's fields
 * gave nothing (no point, or no adapter data), and only while its method is the selected one.
 */
export function deliveryChoicesFromFormData(
  formData: FormData,
  selectedMethodId: string,
): { deliveryPoint?: DeliveryPointFields; shippingAdapterData?: Record<string, string> } {
  const first = (name: string): string => {
    for (const raw of formData.getAll(name)) {
      const value = typeof raw === 'string' ? raw.trim() : '';
      if (value) return value;
    }
    return '';
  };
  const pointOf = (prefix: string, methodId: string): DeliveryPointFields | undefined => {
    const provider = first(`${prefix}deliveryPointProvider`);
    const pointId = first(`${prefix}deliveryPointId`);
    if (!provider || !pointId || !selectedMethodId || methodId !== selectedMethodId) return undefined;
    const label = first(`${prefix}deliveryPointLabel`);
    const address = first(`${prefix}deliveryPointAddress`);
    return { provider, pointId, ...(label ? { label } : {}), ...(address ? { address } : {}) };
  };
  const keptApplies = Boolean(selectedMethodId) && first(`${KEPT_FIELD_PREFIX}deliveryMethodId`) === selectedMethodId;
  const deliveryPoint = pointOf('', first('deliveryPointMethodId'))
    ?? (keptApplies ? pointOf(KEPT_FIELD_PREFIX, selectedMethodId) : undefined);
  const live = shippingAdapterDataFromFormData(formData);
  const kept = keptApplies
    ? shippingAdapterDataFromFormData(formData, `${KEPT_FIELD_PREFIX}${SHIPPING_ADAPTER_DATA_PREFIX}`)
    : undefined;
  // As for the point, by set: a kept value is never mixed into what the carrier's picker sent.
  const shippingAdapterData = live ?? kept;
  return {
    ...(deliveryPoint ? { deliveryPoint } : {}),
    ...(shippingAdapterData ? { shippingAdapterData } : {}),
  };
}
