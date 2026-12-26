import { z } from 'zod';

/** The most addresses one list of recipients holds; entries after them are not used. */
export const EMAIL_RECIPIENTS_MAX = 10;

export interface EmailRecipientList {
  /** The addresses to send to, trimmed and in lower case, each once, in the operator's order. */
  readonly recipients: string[];
  /** The entries that are not an address, as typed (trimmed). */
  readonly invalid: string[];
}

const addressSchema = z.email();

/**
 * The recipients a `string_list` setting names. The settings store validates no list item, so the
 * list is judged when an e-mail is sent.
 */
export function emailRecipientListOf(value: unknown): EmailRecipientList {
  if (!Array.isArray(value)) return { recipients: [], invalid: [] };
  const recipients: string[] = [];
  const invalid: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (trimmed === '') continue;
    const address = trimmed.toLowerCase();
    if (!addressSchema.safeParse(address).success) {
      invalid.push(trimmed);
      continue;
    }
    if (recipients.includes(address) || recipients.length >= EMAIL_RECIPIENTS_MAX) continue;
    recipients.push(address);
  }
  return { recipients, invalid };
}
