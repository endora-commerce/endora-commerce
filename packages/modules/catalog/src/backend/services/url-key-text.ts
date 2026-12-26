import { hasControlCharacter } from '@endora-commerce/contracts';

/** The longest URL key of a product or a category, in code points (`varchar(160)`). */
const URL_KEY_MAX = 160;

/**
 * Whether no product or category can hold `key`: empty, too long, or with a `/` or a control
 * character in it. Such a key is refused before any read.
 *
 * This is wider than the key grammars on purpose: a key outside them can still be one that is
 * redirected, such as a product key in upper case or a category's former spelling.
 */
export function cannotBeAKey(key: string): boolean {
  return key.length === 0 || [...key].length > URL_KEY_MAX || key.includes('/') || hasControlCharacter(key);
}
