import { z } from 'zod';
import { NEWSLETTER_SETTING_CODES, newsletterOptInModeSchema } from '@endora-commerce/contracts';
import type { NewsletterOptInMode } from '@endora-commerce/contracts';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import type { NewsletterTokenHelper } from './token.helper.js';

/**
 * Per-sales-channel opt-in policy (feature 048, research R5). Resolves the
 * single/double mode and confirmation TTL from Settings, and mints the signed
 * confirm/unsubscribe tokens.
 */
export class NewsletterOptInService {
  constructor(
    private readonly settings: SettingsReadPort,
    private readonly tokens: NewsletterTokenHelper,
  ) {}

  /**
   * `null` = no channel for this subscriber, so the platform-wide value applies
   * (feature 072, D-41). Both are per-storefront settings, which is why the
   * caller resolves the *system-default channel* first and only reaches `null`
   * when the deployment has none.
   */
  async resolveMode(salesChannelId: string | null): Promise<NewsletterOptInMode> {
    try {
      return await this.settings.get(
        NEWSLETTER_SETTING_CODES.OPT_IN_MODE,
        salesChannelId,
        newsletterOptInModeSchema,
      );
    } catch {
      return 'double';
    }
  }

  async confirmTtlSeconds(salesChannelId: string | null): Promise<number> {
    try {
      const hours = await this.settings.get(
        NEWSLETTER_SETTING_CODES.CONFIRM_TTL_HOURS,
        salesChannelId,
        z.number(),
      );
      return Math.max(1, Math.floor(hours)) * 3600;
    } catch {
      return 168 * 3600;
    }
  }

  /**
   * The token of a confirmation link. It takes the time the link expires, not a
   * lifetime, so the same sign-up always gives the same token.
   */
  confirmToken(input: {
    readonly subscriberId: string;
    readonly signupId: string | null;
    readonly language: string | null;
    /** Seconds since 1970. */
    readonly expiresAt: number;
  }): string {
    return this.confirmTokenWithExpiry(input).token;
  }

  /** Return the token and the exact expiry signed into its payload. */
  confirmTokenWithExpiry(input: {
    readonly subscriberId: string;
    readonly signupId: string | null;
    readonly language: string | null;
    readonly expiresAt: number;
  }): { token: string; exp: number } {
    const { subscriberId, signupId, language, expiresAt } = input;
    return this.tokens.mintWithExpiry(
      'confirm',
      {
        id: subscriberId,
        ...(signupId === null ? {} : { signupId }),
        ...(language === null ? {} : { language }),
      },
      expiresAt,
      0,
    );
  }

  /**
   * The link of an unsubscribe keeps working for good: `verify` does not read the
   * expiry of its token. `language` is the e-mail's: the link opens its page in it.
   */
  mintUnsubscribeToken(subscriberId: string, language: string): string {
    return this.tokens.mint('unsubscribe', { id: subscriberId, language }, 365 * 24 * 3600);
  }
}
