import { PRODUCT_REVIEWS_SETTING_CODES as CODES, type SettingNoticeProvider } from '@endora-commerce/contracts';

export interface RequestSenderNoticeDeps {
  readonly listChannels: () => Promise<ReadonlyArray<{ readonly id: string }>>;
  readonly requestsSwitchedOn: (salesChannelId: string) => Promise<boolean>;
  /** Whether the shop has stated who sends from the channel and where its privacy policy is. */
  readonly consentSenderStated: (salesChannelId: string) => Promise<boolean>;
}

/**
 * Says beside `product_reviews.requests_enabled` that a channel it is on for asks nobody, because the
 * sender's legal name or the privacy policy is missing in the settings of `customer_accounts`.
 */
export function createRequestSenderNotice(deps: RequestSenderNoticeDeps): SettingNoticeProvider {
  return {
    contributorModuleId: 'product_reviews',
    codes: [CODES.REQUESTS_ENABLED],
    async notice() {
      for (const { id } of await deps.listChannels()) {
        if ((await deps.requestsSwitchedOn(id)) && !(await deps.consentSenderStated(id))) {
          return {
            code: 'consent_sender_missing',
            message:
              "Nothing is sent on at least one channel: Settings → E-mail consents lacks the sender's legal name or the privacy policy address.",
          };
        }
      }
      return null;
    },
  };
}
