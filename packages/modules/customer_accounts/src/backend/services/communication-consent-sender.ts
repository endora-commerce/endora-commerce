import {
  COMMUNICATION_CONSENT_PRIVACY_POLICY_URL_MAX_LENGTH,
  COMMUNICATION_CONSENT_SENDER_NAME_MAX_LENGTH,
  ERROR_CODES,
  type SettingWriteValidator,
} from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';
import type { SalesChannelResolutionPort, SettingsReadPort } from '@endora-commerce/platform/kernel';
import { z } from 'zod';
import { CUSTOMER_ACCOUNTS_SETTING_CODES as CODES } from '../../manifest.js';

/**
 * Who sends the e-mails a customer consents to, per sales channel
 * (`specs/215-product-reviews/contracts/communication-consents.md` §1a). Both values come from the
 * shop's settings; without either, the channel offers no consent and nothing is sent from it.
 */
export interface CommunicationConsentSender {
  /** The sender's full legal name. */
  readonly senderName: string;
  readonly privacyPolicyUrl: string;
  /** The channel's name in the language, or in its default language, or its code. */
  readonly shopName: (language: string) => string;
}

export interface CommunicationConsentSendersDeps {
  readonly settings: Pick<SettingsReadPort, 'get'>;
  readonly channels: Pick<SalesChannelResolutionPort, 'getById'>;
}

export class CommunicationConsentSenders {
  constructor(private readonly deps: CommunicationConsentSendersDeps) {}

  /** The channel's sender, or `null` while the shop has not said who that is and where its policy is. */
  async of(salesChannelId: string): Promise<CommunicationConsentSender | null> {
    const channel = await this.deps.channels.getById(salesChannelId);
    if (channel === null) return null;
    const [name, url] = await Promise.all([
      this.deps.settings.get(CODES.CONSENT_SENDER_NAME, salesChannelId, z.string()),
      this.deps.settings.get(CODES.CONSENT_PRIVACY_POLICY_URL, salesChannelId, z.string()),
    ]);
    const [senderName, privacyPolicyUrl] = [name.trim(), url.trim()];
    if (senderName === '' || !isWebAddress(privacyPolicyUrl)) return null;
    return { senderName, privacyPolicyUrl, shopName: (language) => nameOf(channel, language) };
  }

  /** The channel's present name for the customer's list; `null` when the channel is gone. */
  async shopNameOf(salesChannelId: string, language: string): Promise<string | null> {
    const channel = await this.deps.channels.getById(salesChannelId);
    return channel === null ? null : nameOf(channel, language);
  }
}

type NamedChannel = NonNullable<Awaited<ReturnType<SalesChannelResolutionPort['getById']>>>;

function nameOf(channel: NamedChannel, language: string): string {
  return channel.name[language] ?? channel.name[language.split('-')[0]!] ?? channel.name[channel.defaultLanguage] ?? channel.code;
}

function isWebAddress(value: string): boolean {
  if (value.length > COMMUNICATION_CONSENT_PRIVACY_POLICY_URL_MAX_LENGTH || /\s/.test(value)) return false;
  try {
    return ['https:', 'http:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** Refuses a name or an address a customer could not be shown. An empty value takes the offer back. */
export function createConsentSenderSettingValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'customer_accounts',
    codes: [CODES.CONSENT_SENDER_NAME, CODES.CONSENT_PRIVACY_POLICY_URL],
    async validate({ code, proposedValue }) {
      if (typeof proposedValue !== 'string' || proposedValue.trim() === '') return;
      const value = proposedValue.trim();
      if (code === CODES.CONSENT_PRIVACY_POLICY_URL) {
        if (!isWebAddress(value)) refuse(code, 'settingRefusals.privacyPolicyAddress', 'The address of the privacy policy has to be a full web address, starting with https:// or http://.');
      } else if (value.length > COMMUNICATION_CONSENT_SENDER_NAME_MAX_LENGTH || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) {
        refuse(code, 'settingRefusals.senderName', `The legal name has to fit on one line, at most ${COMMUNICATION_CONSENT_SENDER_NAME_MAX_LENGTH} characters.`, {
          max: COMMUNICATION_CONSENT_SENDER_NAME_MAX_LENGTH,
        });
      }
    },
  };
}

function refuse(setting: string, key: string, message: string, params?: Record<string, number>): never {
  throw localizableError(new HttpError(422, ERROR_CODES.VALIDATION_FAILED, message, { setting }), {
    moduleId: 'customer_accounts',
    key,
    ...(params ? { params } : {}),
  });
}
