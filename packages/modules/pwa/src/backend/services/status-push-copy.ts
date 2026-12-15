import {
  pickOperatorText,
  type OrderStatusDefinitionRecord,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';

/**
 * The pure rules behind an order status push's sentence
 * (`specs/149-pwa-order-status-push/` research R-8 – R-10): which language,
 * which status label, which bundle key, which parameters and which deep link.
 *
 * A push is rendered by the device from the payload, so there is no consumer
 * with a catalogue to translate a key — the backend sends the sentence
 * (translation-boundary case 1). The sentences themselves live in this
 * module's own `i18n/{en,pl}.json` and are rendered through `_i18n`; nothing
 * here translates.
 */

/**
 * The channel's default language reduced to its primary subtag when that is an
 * enabled translation language; anything else is English (FR-010, issue #2457).
 */
export function notificationLanguage(channelLanguage: string | null | undefined): TranslationLanguage {
  return messageLanguageOf(channelLanguage?.trim());
}

/**
 * The shop's own label for a status (FR-011, issue #2457): the name in the
 * notification language, then one of the same primary language, then the
 * default name, then the English name, then the code. A blank label counts as
 * missing.
 */
export function orderStatusLabel(
  code: string,
  definition: OrderStatusDefinitionRecord | null,
  language: TranslationLanguage,
): string {
  if (!definition) return code;
  return pickOperatorText(definition.name, language, definition.defaultName.trim()).trim() || code;
}

/** A sentence to render: two bundle keys, their parameters, and where a tap lands. */
export interface StatusPushCopy {
  titleKey: string;
  bodyKey: string;
  params: Record<string, string>;
  url: string;
}

/** An order status change: names the order and its new status, opens the order (FR-013). */
export function orderStatusCopy(input: {
  orderId: string;
  businessId: string;
  statusLabel: string;
}): StatusPushCopy {
  return {
    titleKey: 'notification.orderStatus.title',
    bodyKey: 'notification.orderStatus.body',
    params: { orderNumber: input.businessId, status: input.statusLabel },
    url: `/orders/${input.orderId}`,
  };
}
