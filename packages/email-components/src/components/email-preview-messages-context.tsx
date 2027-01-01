// `core` bundle messages for the authoring canvas (issue #2457).

import { createContext, useContext } from 'react';

/**
 * The `core` bundle of the language being edited, key → text, as the editor
 * fetched it. A block's canvas copy that names a key (`previewHintKey`) is read
 * from it; a key it does not carry, and an editor that supplies none, leave the
 * block's built-in copy standing.
 */
export type EmailPreviewMessages = Readonly<Record<string, string>>;

const EMPTY: EmailPreviewMessages = {};

const EmailPreviewMessagesContext = createContext<EmailPreviewMessages>(EMPTY);

export const EmailPreviewMessagesProvider = EmailPreviewMessagesContext.Provider;

export function useEmailPreviewMessages(): EmailPreviewMessages {
  return useContext(EmailPreviewMessagesContext);
}
