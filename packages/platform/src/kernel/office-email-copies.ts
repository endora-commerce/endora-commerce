import {
  emailRecipientListOf,
  type TransactionalEmailSendInput,
  type TransactionalEmailSender,
  type TransactionalSendOutcome,
} from '@endora-commerce/contracts';
import { z } from 'zod';

import { rethrowIfModuleDisabled } from './lifecycle/plugin-helpers.js';
import type { SettingsReadPort } from './ports/settings.js';

/** What the copies of one e-mail need besides the e-mail itself. */
export interface OfficeEmailCopies {
  sender: TransactionalEmailSender;
  settings: Pick<SettingsReadPort, 'get'>;
  /** The `string_list` setting that names the office's addresses. */
  settingCode: string;
  /**
   * The customer's e-mail without its address. Each copy says `copy: true` in `meta`, for a sender
   * that puts anything personal to the customer into a message.
   */
  message: Omit<TransactionalEmailSendInput, 'to'>;
  /** The customer's address, which gets no second copy; `null` when there is none. */
  customerEmail: string | null;
  /** Each copy that did not go out, and why. */
  notSent: (reason: string, error?: unknown) => void;
}

/** The outcomes that say something about the e-mail itself, so every other copy would answer the same. */
const ANSWERS_FOR_ALL: ReadonlySet<TransactionalSendOutcome['status']> = new Set(['deactivated', 'no_transport', 'no_definition']);

/**
 * Sends the shop's office its copies of an e-mail to a customer (issue #3121): one message to each
 * address of the setting, read for the message's sales channel. Best-effort — a refused address or
 * a failed copy is reported and stops no other — and it never answers for the customer's own e-mail.
 */
export async function sendOfficeEmailCopies(copies: OfficeEmailCopies): Promise<void> {
  const { sender, notSent } = copies;
  // Issue #3029 — the unsubscribe address withdraws the customer's consent; a copy never names it.
  const { listUnsubscribe: _customersOnly, ...message } = copies.message;
  let list: ReturnType<typeof emailRecipientListOf>;
  try {
    list = emailRecipientListOf(await copies.settings.get(copies.settingCode, message.salesChannelId, z.unknown()));
  } catch (error) {
    rethrowIfModuleDisabled(error);
    notSent('recipients_not_read', error);
    return;
  }
  for (const _entry of list.invalid) notSent('invalid_recipient');
  const customer = copies.customerEmail?.trim().toLowerCase();
  for (const to of list.recipients) {
    if (to === customer) continue;
    try {
      const outcome = await sender.send({
        ...message,
        to,
        messageId: `${message.messageId}:${to}`,
        meta: { ...message.meta, copy: true },
      });
      if (outcome.status === 'sent') continue;
      notSent(outcome.status);
      if (ANSWERS_FOR_ALL.has(outcome.status)) return;
    } catch (error) {
      rethrowIfModuleDisabled(error);
      notSent('failed', error);
    }
  }
}
