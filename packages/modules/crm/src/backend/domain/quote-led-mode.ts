import type { SettingNoticeProvider } from '@endora-commerce/contracts';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { z } from 'zod';
import { CRM_SETTING_CODES } from '../../manifest.js';

const booleanSetting = z.boolean();

/**
 * Whether quote-led mode is on (`specs/209-quote-led-crm/` FR-001, research R-02): the one
 * reader of `crm.quote_led_mode`, platform-wide. Asked per use, never cached in a singleton, so
 * an operator's switch takes effect on the next event, request or sweep tick.
 */
export async function isQuoteLedMode(settings: Pick<SettingsReadPort, 'get'>): Promise<boolean> {
  return (await settings.get(CRM_SETTING_CODES.QUOTE_LED_MODE, null, booleanSetting)) === true;
}

/** The token the Settings screen looks up as `settingLabels.<code>.notice.<token>`. */
export const INCLUDED_IN_QUOTE_LED_MODE = 'included_in_quote_led_mode' as const;

/**
 * FR-002 — while the mode is on, `crm.auto_create_from_quote_requests` is shown as included in
 * it: every new quote gets its own Opportunity whatever that setting says.
 */
export function createQuoteLedAutoCreateNotice(settings: Pick<SettingsReadPort, 'get'>): SettingNoticeProvider {
  return {
    contributorModuleId: 'crm',
    codes: [CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS],
    async notice() {
      if (!(await isQuoteLedMode(settings))) return null;
      return {
        code: INCLUDED_IN_QUOTE_LED_MODE,
        message: 'Included in quote-led mode: every new quote gets its own opportunity whatever this says.',
      };
    },
  };
}
