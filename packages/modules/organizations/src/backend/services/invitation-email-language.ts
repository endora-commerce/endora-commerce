import type { TranslationLanguage } from '@endora-commerce/contracts';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';

/**
 * The language the template invitation e-mail is written in, for the role label
 * it shows (#667, FR-008): the system-default sales channel's default language —
 * which is what `templateEmailPort` sends in, the invitee's own language being
 * unknown — reduced to an enabled translation language, else English (issue
 * #2457).
 */
export async function invitationEmailLanguage(channels: {
  getSystemDefault(): Promise<{ defaultLanguage: string }>;
}): Promise<TranslationLanguage> {
  return messageLanguageOf((await channels.getSystemDefault()).defaultLanguage);
}
