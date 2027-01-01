import type { BackendServerHandle } from './test-server.js';

/** The two settings of `customer_accounts` without which a sales channel offers no consent to e-mails. */
export const CONSENT_SENDER_SETTINGS = {
  name: 'customer_accounts.consent_sender_name',
  privacyPolicyUrl: 'customer_accounts.consent_privacy_policy_url',
} as const;

export const TEST_CONSENT_SENDER = { name: 'Consent Test Ltd.', privacyPolicyUrl: 'https://consent.example.test/privacy' } as const;

const ADMIN = { b2b_session: 'stub-admin-session' };

/** States who sends e-mails from the channels, through the route an administrator uses. */
export async function setConsentSender(
  h: BackendServerHandle,
  salesChannelCodes: readonly string[],
  sender: { readonly name?: string; readonly privacyPolicyUrl?: string } = TEST_CONSENT_SENDER,
): Promise<void> {
  for (const key of ['name', 'privacyPolicyUrl'] as const) {
    const value = sender[key];
    if (value === undefined) continue;
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/settings/${CONSENT_SENDER_SETTINGS[key]}/value`,
      cookies: ADMIN,
      payload: { scope: 'subset', salesChannelCodes, value },
    });
    if (res.statusCode !== 200) throw new Error(`the consent sender was refused: ${res.statusCode} ${res.body}`);
  }
}

export async function clearConsentSender(h: BackendServerHandle, salesChannelCodes: readonly string[]): Promise<void> {
  for (const code of Object.values(CONSENT_SENDER_SETTINGS)) {
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/settings/${code}/values?salesChannelCodes=${salesChannelCodes.join(',')}`,
      cookies: ADMIN,
    });
    if (res.statusCode !== 200) throw new Error(`the consent sender could not be cleared: ${res.statusCode} ${res.body}`);
  }
}
