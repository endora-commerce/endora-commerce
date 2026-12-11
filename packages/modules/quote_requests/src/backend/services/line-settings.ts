import { z } from 'zod';
import { SettingNotRegistered, type SettingsReadPort } from '@endora-commerce/platform/kernel';
import { QUOTE_REQUESTS_SETTING_CODES } from '../../manifest.js';

/**
 * `specs/208-quote-line-editing/` (data-model §1.5; Q-11, Q-17) — how the two line settings read.
 * Both hold catalogue attribute **keys** and are read platform-wide only (N-03). Pure, so the
 * readers in `index.ts` stay one line each and a stored value of the wrong shape degrades to
 * "nothing chosen" instead of failing the quote screens.
 */

/**
 * `quote_requests.line_attribute_columns` — the keys in the stored order. Anything that is not a
 * list reads as no columns; an entry that is not a non-empty string, or repeats an earlier one, is
 * left out. Whether a key still names an attribute is the consumer's question.
 */
export function lineAttributeColumnsFromSetting(stored: unknown): string[] {
  if (!Array.isArray(stored)) return [];
  const keys: string[] = [];
  for (const entry of stored) {
    if (typeof entry === 'string' && entry !== '' && !keys.includes(entry)) keys.push(entry);
  }
  return keys;
}

/** `quote_requests.kind_attribute` — the stored key, `''` (no summary) for anything else. */
export function kindAttributeFromSetting(stored: unknown): string {
  return typeof stored === 'string' ? stored : '';
}

/** The two readers, as the module's container registration `quoteLineSettingsReaders`. */
export interface LineSettingsReaders {
  /** `quote_requests.line_attribute_columns`, platform-wide: keys in the stored order. */
  lineAttributeColumns(): Promise<string[]>;
  /** `quote_requests.kind_attribute`, platform-wide: a key, `''` for none. */
  kindAttribute(): Promise<string>;
}

/**
 * Both settings are read **platform-wide** (`salesChannelId: null`: the all-channels value, else
 * the manifest default), never through a sales channel: they are store-wide (N-03), the validator
 * refuses a per-channel write, and a per-channel row seeded some other way must not change them.
 * Read without a shape, so a malformed value degrades to "nothing chosen" through the normalisers.
 */
export function createLineSettingsReaders(settings: Pick<SettingsReadPort, 'get'>): LineSettingsReaders {
  const read = async (code: string): Promise<unknown> => {
    try {
      return await settings.get<unknown>(code, null, z.unknown());
    } catch (error) {
      if (error instanceof SettingNotRegistered) return undefined;
      throw error;
    }
  };
  return {
    lineAttributeColumns: async () =>
      lineAttributeColumnsFromSetting(await read(QUOTE_REQUESTS_SETTING_CODES.LINE_ATTRIBUTE_COLUMNS)),
    kindAttribute: async () => kindAttributeFromSetting(await read(QUOTE_REQUESTS_SETTING_CODES.KIND_ATTRIBUTE)),
  };
}
