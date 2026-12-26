// The storefront the e-mails about a case link to: the case's channel's
// `sales_channels.storefront_url`, else the deployment's `storefrontBaseUrl`
// (issue #3206).
//
// The same two rungs `organizations` and `mfa` read, kept here rather than
// imported because each module owns its own copy of an outside read
// (Constitution I).

import { SettingNotRegistered, SettingOutOfScopeForChannel } from '@endora-commerce/platform/kernel';

export function createStorefrontOriginResolver(
  readSetting: (salesChannelId: string) => Promise<string | null>,
  fallback: string | undefined,
): (salesChannelId: string) => Promise<string> {
  const fallbackOrigin = withoutTrailingSlash((fallback ?? '').trim());
  return async (salesChannelId) => {
    let configured: string | null = null;
    try {
      configured = await readSetting(salesChannelId);
    } catch (error) {
      // "Not configured here" — `sales_channels` absent, or the setting not
      // readable for this channel — and no other failure.
      if (!(error instanceof SettingNotRegistered || error instanceof SettingOutOfScopeForChannel)) throw error;
    }
    const value = configured?.trim() ?? '';
    return isHttpUrl(value) ? withoutTrailingSlash(value) : fallbackOrigin;
  };
}

function isHttpUrl(value: string): boolean {
  if (value === '') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function withoutTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}
