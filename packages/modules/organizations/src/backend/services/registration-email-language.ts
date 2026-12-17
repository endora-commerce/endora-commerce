import type { TranslationLanguage } from '@endora-commerce/contracts';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';

/**
 * The language the new-registration e-mail is written in (issue #94): it goes
 * to the configured addresses, whose readers' language nobody recorded, so the
 * system-default sales channel's default language — the language the template
 * path sends in — reduced to an enabled translation language, else English
 * (issue #2457).
 */
export async function registrationEmailLanguage(channels: {
  getSystemDefault(): Promise<{ defaultLanguage: string }>;
}): Promise<TranslationLanguage> {
  return messageLanguageOf((await channels.getSystemDefault()).defaultLanguage);
}
