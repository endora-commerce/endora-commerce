import { EMAIL_RECIPIENTS_MAX, emailRecipientListOf, type EmailRecipientList } from '@endora-commerce/contracts';
import { z } from 'zod';

/**
 * Who receives the *new case* e-mail (`specs/180-off-platform-complaints/` FR-A01,
 * research R-4).
 *
 * `returns.new_case_recipients` is a `string_list` setting, and the settings store
 * validates no list item — `orders.confirmation_recipients` is the precedent. So the
 * list is judged here, when the e-mail is sent: trimmed and lower-cased, each
 * address once, entries that are not an address set aside to be reported as
 * `invalid_recipient`, and at most the first {@link NEW_CASE_RECIPIENTS_MAX} kept.
 */

export const NEW_CASE_RECIPIENTS_SETTING = 'returns.new_case_recipients';
export const NEW_CASE_RECIPIENTS_MAX = EMAIL_RECIPIENTS_MAX;

export type RecipientList = EmailRecipientList;

export const parseNewCaseRecipients = emailRecipientListOf;

/**
 * The effective list for a channel: the settings store answers the channel's value
 * where it has one and the global one otherwise (a channel's list *replaces* the
 * global, it does not add to it). `null` reads the global value.
 */
export function createNewCaseRecipientResolver(deps: {
  /** `SettingsReadPort.get`, read raw: the items are judged here, not by the store. */
  readonly settings: { get(code: string, salesChannelId: string | null, schema: z.ZodType<unknown>): Promise<unknown> };
}): (salesChannelId: string | null) => Promise<RecipientList> {
  return async (salesChannelId) =>
    parseNewCaseRecipients(await deps.settings.get(NEW_CASE_RECIPIENTS_SETTING, salesChannelId, z.unknown()));
}
