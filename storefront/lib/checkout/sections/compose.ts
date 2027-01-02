import { hiddenSections, localSections } from '../local-sections';
import { KEPT_FIELD_PREFIX, SHIPPING_ADAPTER_DATA_PREFIX } from '../shipping-adapter-data';
import type { CheckoutSection } from './contract';
import { TEMPLATE_CHECKOUT_SECTIONS } from './index';

/**
 * Issue #2681 — the form field names the core checkout renders or reads, which no section may take.
 */
export const CORE_CHECKOUT_FIELDS: ReadonlySet<string> = new Set([
  'deliveryAddressId',
  'billingAddressId',
  'deliveryMethodId',
  'paymentMethodId',
  'payerOrganizationId',
  'payerBillingAddressId',
  'billingSameAsShipping',
  'billingCompanyName',
  'billingTaxId',
  'billingMode',
  'billingRegisteredAddress',
  'shippingMode',
  'companyInvoice',
  'promotionCode',
  'couponCode',
  'couponIntent',
  'customerNote',
  'expectedTotal',
  'expectedTotalCurrency',
  'deliveryPointMethodId',
  'deliveryPointProvider',
  'deliveryPointId',
  'deliveryPointLabel',
  'deliveryPointAddress',
  'id',
]);

/** Prefixes of the core checkout's field families: a new address, a carrier's data, a kept choice. */
const CORE_FIELD_PREFIXES: readonly string[] = ['delivery_', 'billing_', SHIPPING_ADAPTER_DATA_PREFIX, KEPT_FIELD_PREFIX];

/** `<moduleId>.<localName>` — the module id grammar, then the name its value takes in the module's slice. */
const SECTION_ID = /^[a-z][a-z0-9_]*\.[a-z][a-zA-Z0-9_]{0,63}$/;

/** The module a section belongs to: the first segment of its id. */
export function sectionModule(section: Pick<CheckoutSection, 'id'>): string {
  return section.id.slice(0, section.id.indexOf('.'));
}

/** The section's name in its module's slice of `extensions`: the second segment of its id. */
export function sectionLocalName(section: Pick<CheckoutSection, 'id'>): string {
  return section.id.slice(section.id.indexOf('.') + 1);
}

function isCoreField(field: string): boolean {
  return CORE_CHECKOUT_FIELDS.has(field) || CORE_FIELD_PREFIXES.some((prefix) => field.startsWith(prefix));
}

/**
 * The template's sections and the shop's, less the hidden ones, sorted by `order` and then by `id`.
 *
 * Refuses — throws, so the page fails where its author runs it rather than in front of a buyer — an
 * id that is not `<moduleId>.<localName>`, two sections with one id, and a field the core checkout or
 * another section already uses.
 */
export function composeCheckoutSections({
  template,
  local,
  hidden,
}: {
  template: readonly CheckoutSection[];
  local: readonly CheckoutSection[];
  hidden: readonly string[];
}): readonly CheckoutSection[] {
  const ids = new Set<string>();
  const fields = new Map<string, string>();
  for (const section of [...template, ...local]) {
    if (!SECTION_ID.test(section.id)) {
      throw new Error(`[checkout-sections] '${section.id}' is not a section id: it is '<moduleId>.<localName>'.`);
    }
    if (ids.has(section.id)) throw new Error(`[checkout-sections] two sections have the id '${section.id}'.`);
    ids.add(section.id);
    for (const field of section.fields) {
      if (isCoreField(field)) {
        throw new Error(`[checkout-sections] '${section.id}' declares the field '${field}', which the core checkout uses.`);
      }
      const owner = fields.get(field);
      if (owner !== undefined) {
        throw new Error(`[checkout-sections] '${section.id}' declares the field '${field}', which '${owner}' declares.`);
      }
      fields.set(field, section.id);
    }
  }
  const removed = new Set(hidden);
  return [...template, ...local]
    .filter((section) => !removed.has(section.id))
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The sections this checkout renders: the template's and the shop's own (`../local-sections.tsx`). */
export function checkoutSections(): readonly CheckoutSection[] {
  return composeCheckoutSections({ template: TEMPLATE_CHECKOUT_SECTIONS, local: localSections, hidden: hiddenSections });
}
