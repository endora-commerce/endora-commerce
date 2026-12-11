import { describe, expect, it, vi } from 'vitest';
import { CRM_SETTING_CODES } from '../../manifest.js';
import { createQuoteLedAutoCreateNotice, INCLUDED_IN_QUOTE_LED_MODE, isQuoteLedMode } from './quote-led-mode.js';

/** `specs/209-quote-led-crm/` T021 — the mode's one reader and the notice it puts beside the old setting. */
function settings(value: unknown) {
  return { get: vi.fn(async () => value) } as never as { get: ReturnType<typeof vi.fn> };
}

describe('quote-led mode', () => {
  it('reads crm.quote_led_mode platform-wide, every time it is asked', async () => {
    const read = settings(true);
    expect(await isQuoteLedMode(read as never)).toBe(true);
    expect(await isQuoteLedMode(read as never)).toBe(true);
    expect(read.get).toHaveBeenCalledTimes(2);
    expect(read.get.mock.calls[0]?.slice(0, 2)).toEqual([CRM_SETTING_CODES.QUOTE_LED_MODE, null]);
  });

  it('is off unless the value is true', async () => {
    for (const value of [false, null, undefined, 'true', 1]) {
      expect(await isQuoteLedMode(settings(value) as never), String(value)).toBe(false);
    }
  });

  it('says the old auto-create setting is included while the mode is on, and nothing while it is off', async () => {
    const on = createQuoteLedAutoCreateNotice(settings(true) as never);
    expect(on.codes).toEqual([CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS]);
    expect(on.contributorModuleId).toBe('crm');
    const input = { code: CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, ownerModuleId: 'crm', value: false };
    expect(await on.notice(input)).toMatchObject({ code: INCLUDED_IN_QUOTE_LED_MODE });
    expect(await createQuoteLedAutoCreateNotice(settings(false) as never).notice(input)).toBeNull();
  });
});
