import { z } from 'zod';
import type { InlineRichMark, InlineRichText } from '@endora-commerce/contracts';
import { SettingNotRegistered, SettingOutOfScopeForChannel, type SettingsReadPort } from '@endora-commerce/platform/kernel';

/** Where the platform's own consent text links to: a page a new shop does not have. */
const PLACEHOLDER_HREF = '/privacy-policy';

/** The address of the channel's privacy policy, a setting of `customer_accounts`. */
const PRIVACY_POLICY_URL_SETTING = 'customer_accounts.consent_privacy_policy_url';

/**
 * The platform's own consent text, as it is shown until an operator has reviewed
 * it (issue #3179): its placeholder link leads to the channel's privacy policy,
 * or, where the channel names none, keeps its words and is no link. Any other
 * link is left as it is.
 */
export function withPrivacyPolicyLink(text: InlineRichText, url: string | null): InlineRichText {
  const relink = (mark: InlineRichMark): InlineRichMark[] => {
    if (mark.type !== 'link' || mark.attrs.href !== PLACEHOLDER_HREF) return [mark];
    return url === null ? [] : [{ ...mark, attrs: { ...mark.attrs, href: url } }];
  };
  const [paragraph] = text.content;
  if (!paragraph?.content) return text;
  const content = paragraph.content.map((node) => {
    if (node.type !== 'text' || !node.marks) return node;
    const { marks, ...plain } = node;
    const kept = marks.flatMap(relink);
    return kept.length > 0 ? { ...plain, marks: kept } : plain;
  });
  return { ...text, content: [{ ...paragraph, content }] };
}

/** The channel's privacy policy address, or `null` where it has none, or the setting is not there. */
export async function readPrivacyPolicyUrl(settings: Pick<SettingsReadPort, 'get'>, channelId: string): Promise<string | null> {
  try {
    const url = (await settings.get(PRIVACY_POLICY_URL_SETTING, channelId, z.string())).trim();
    return /^https?:\/\/[^\s]+$/i.test(url) ? url : null;
  } catch (error) {
    // The two conditions that mean "not configured here", and no others.
    if (error instanceof SettingNotRegistered || error instanceof SettingOutOfScopeForChannel) return null;
    throw error;
  }
}
