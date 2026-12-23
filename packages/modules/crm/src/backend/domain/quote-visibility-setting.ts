import { quoteRequestVisibilitySettingSchema } from '@endora-commerce/contracts';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';

/** `quote_requests`' own code; its values are published in the contracts. */
const QUOTE_REQUESTS_VISIBILITY = 'quote_requests.visibility';

/**
 * Whether `quote_requests` narrows administrators to their own quotes
 * (`specs/222-quote-request-visibility/` FR-014). Who sees which quote is that module's answer,
 * given by its read port; this only says whether the rule is on, so that with the setting off crm
 * asks nothing more and behaves as it did. Asked per use, never cached, and only while
 * `quote_requests` is present.
 */
export async function areQuotesNarrowed(settings: Pick<SettingsReadPort, 'get'>): Promise<boolean> {
  return (await settings.get(QUOTE_REQUESTS_VISIBILITY, null, quoteRequestVisibilitySettingSchema)) !== 'everyone';
}
