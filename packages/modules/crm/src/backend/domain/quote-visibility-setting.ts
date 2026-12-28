import { QUOTE_REQUEST_VISIBILITY_SETTING_CODE, quoteRequestVisibilitySettingSchema } from '@endora-commerce/contracts';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';

/**
 * Whether `quote_requests` narrows administrators to their own quotes
 * (`specs/222-quote-request-visibility/` FR-014). Who sees which quote is that module's answer,
 * given by its read port; this only says whether the rule is on, so that with the setting off crm
 * asks nothing more and behaves as it did. Asked per use, never cached, and only while
 * `quote_requests` is present.
 */
export async function areQuotesNarrowed(settings: Pick<SettingsReadPort, 'get'>): Promise<boolean> {
  const visibility = await settings.get(QUOTE_REQUEST_VISIBILITY_SETTING_CODE, null, quoteRequestVisibilitySettingSchema);
  return visibility !== 'everyone';
}
