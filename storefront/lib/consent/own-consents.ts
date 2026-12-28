import { getOwnConsents } from '../api/communication-consents';

/**
 * Whether the account menu offers *E-mail consents*: while there is one to withdraw, or while a module
 * that asks for one is on. Not when the list cannot be read; the page itself always answers.
 */
export async function offersConsentsPage(session: string, salesChannelCode?: string, locale?: string): Promise<boolean> {
  try {
    const { consents, offered } = await getOwnConsents(session, salesChannelCode, locale);
    return offered || consents.length > 0;
  } catch {
    return false;
  }
}
