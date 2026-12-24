import { PRODUCT_REVIEWS_SETTING_CODES as CODES, type SettingNoticeProvider } from '@endora-commerce/contracts';

export interface RequestSenderNoticeDeps {
  readonly listChannels: () => Promise<ReadonlyArray<{ readonly id: string; readonly languages: readonly string[] }>>;
  readonly requestsSwitchedOn: (salesChannelId: string) => Promise<boolean>;
  /** Whether the shop has stated who sends from the channel and where its privacy policy is. */
  readonly consentSenderStated: (salesChannelId: string) => Promise<boolean>;
  /** Whether the consent's text in the language can be shown: the shop's own one has to name the sender. */
  readonly canBeAgreedTo: (salesChannelId: string, language: string) => Promise<boolean>;
}

/**
 * Says beside `product_reviews.requests_enabled` that a channel it is on for asks nobody: the sender's legal
 * name or the privacy policy is missing in the settings of `customer_accounts`, or the consent text of one
 * of its languages was reworded and no longer names the sender.
 */
export function createRequestSenderNotice(deps: RequestSenderNoticeDeps): SettingNoticeProvider {
  return {
    contributorModuleId: 'product_reviews',
    codes: [CODES.REQUESTS_ENABLED],
    async notice() {
      for (const { id, languages } of await deps.listChannels()) {
        if (!(await deps.requestsSwitchedOn(id))) continue;
        if (!(await deps.consentSenderStated(id))) {
          return {
            code: 'consent_sender_missing',
            message:
              "Nothing is sent on at least one channel: Settings → E-mail consents lacks the sender's legal name or the privacy policy address.",
          };
        }
        const askable = await Promise.all(languages.map((language) => deps.canBeAgreedTo(id, language)));
        if (askable.includes(false)) {
          return {
            code: 'consent_text_unnamed',
            message:
              "Customers are not asked in at least one language: the consent text or the notice under it lacks {company} or is too long. Correct it in Settings → Translations.",
          };
        }
      }
      return null;
    },
  };
}
