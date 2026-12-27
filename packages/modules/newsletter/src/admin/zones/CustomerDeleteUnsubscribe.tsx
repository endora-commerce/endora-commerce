import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AdminZoneProps, CustomerNewsletterSubscriptions } from '@endora-commerce/contracts';
import { ApiError, useAuth, useSaveParticipant, type SaveParticipantHandlers } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Checkbox } from '@endora-commerce/admin-kit/ui';
import { newsletterClient } from '../api/newsletter-client.js';

interface Choice {
  /** The subscriptions the account owns. */
  readonly unsubscribe: boolean;
  /** The one that has only the account's address. */
  readonly sameAddress: boolean;
}

type Read =
  | { readonly phase: 'loading' }
  | { readonly phase: 'none' }
  | { readonly phase: 'failed' }
  | { readonly phase: 'found'; readonly subscriptions: CustomerNewsletterSubscriptions };

/** The state before the operator's answer: the subscription goes on. */
const KEEPS: Choice = { unsubscribe: false, sameAddress: false };
const STOPS: Choice = { unsubscribe: true, sameAddress: false };

/** The subscriptions that still receive, or wait to receive, the newsletter. */
async function readSubscriptions(customerAccountId: string): Promise<Read> {
  try {
    const subscriptions = await newsletterClient.accountSubscriptions(customerAccountId);
    return subscriptions.owned.length === 0 && subscriptions.sameAddress === null
      ? { phase: 'none' }
      : { phase: 'found', subscriptions };
  } catch (err) {
    // Switched off since the dialog opened: there is nothing to ask.
    if (err instanceof ApiError && err.envelope.error.code === 'MODULE_DISABLED') return { phase: 'none' };
    return { phase: 'failed' };
  }
}

/**
 * `newsletter`'s question in the dialog that deletes a customer
 * (`customer.delete.choices`), and in the one that removes a member of an organization
 * (`organization.member.remove.choices`): should the subscription end with the account.
 *
 * Preselected for an active or pending subscription the account owns, as the
 * erasure matches them. One that has only the account's address is said to be
 * there and is **not** preselected: nobody has shown whose it is, so the
 * operator decides. The dialog writes it after the deletion, through this module's own unsubscribe
 * route, so the Command, its audit entry and the withdrawn consent records are
 * those of any other unsubscribe.
 *
 * The part is staged from the first render, before the read is back: an
 * operator who confirms faster than that waits for the answer, and is asked
 * instead of having the subscription go on unsaid.
 *
 * An operator who may not read subscribers is not asked, like one who may not
 * unsubscribe (the zone declaration's permission): neither could act on it.
 */
export function CustomerDeleteUnsubscribe({
  customerId,
  saveSession,
}: AdminZoneProps<'customer.delete.choices' | 'organization.member.remove.choices'>): ReactNode {
  const t = useTranslation('newsletter');
  const canRead = useAuth().hasPermission('newsletter:read');
  const [read, setRead] = useState<Read>({ phase: 'loading' });
  const shown = useRef<Read['phase']>('loading');
  shown.current = read.phase;
  // Unsubscribed already, so a retry names only what is left.
  const done = useRef(new Set<string>());
  const pending = useRef<Promise<Read> | null>(null);

  const handlers = useMemo<SaveParticipantHandlers<Choice>>(
    () => ({
      changeCount: (draft, baseline) =>
        Number(draft.unsubscribe && !baseline.unsubscribe) + Number(draft.sameAddress && !baseline.sameAddress),
      validate: async () => {
        const seen = shown.current;
        const answer = await pending.current;
        if (seen !== 'loading' || answer === null || answer.phase === 'none') return { fields: {} };
        return {
          fields: {},
          message: answer.phase === 'found' ? t('customerDelete.found') : t('customerDelete.readFailed'),
        };
      },
      save: async (draft) => {
        const answer = await pending.current;
        if (answer?.phase === 'found') {
          const { owned, sameAddress } = answer.subscriptions;
          const chosen = [...(draft.unsubscribe ? owned : []), ...(draft.sameAddress && sameAddress ? [sameAddress] : [])];
          for (const { id } of chosen) {
            if (done.current.has(id)) continue;
            const { version } = await newsletterClient.getSubscriber(id);
            await newsletterClient.unsubscribe(id, version, t('customerDelete.reason'));
            done.current.add(id);
          }
        }
        return draft;
      },
    }),
    [t],
  );
  const { draft, setDraft } = useSaveParticipant(
    saveSession,
    { key: 'unsubscribe', label: t('customerDelete.part'), writable: canRead, loaded: KEEPS },
    handlers,
  );

  const setChoice = useRef(setDraft);
  setChoice.current = setDraft;
  useEffect(() => {
    if (!canRead) return undefined;
    let alive = true;
    const request = readSubscriptions(customerId);
    pending.current = request;
    setRead({ phase: 'loading' });
    setChoice.current(STOPS);
    void request.then((answer) => {
      if (!alive) return;
      if (answer.phase !== 'found' || answer.subscriptions.owned.length === 0) setChoice.current(KEEPS);
      setRead(answer);
    });
    return (): void => {
      alive = false;
    };
  }, [customerId, canRead]);

  if (read.phase === 'failed') return <p role="alert">{t('customerDelete.readFailed')}</p>;
  if (read.phase !== 'found') return null;
  const { owned, sameAddress } = read.subscriptions;
  const choice = draft ?? (owned.length > 0 ? STOPS : KEEPS);
  return (
    <div className="space-y-3">
      {owned.length > 0 ? (
        <Option
          label={t('customerDelete.label')}
          help={t('customerDelete.help')}
          checked={choice.unsubscribe}
          onChange={(unsubscribe): void => setDraft({ ...choice, unsubscribe })}
        />
      ) : null}
      {sameAddress ? (
        <Option
          label={t('customerDelete.addressLabel')}
          help={t('customerDelete.addressHelp')}
          checked={choice.sameAddress}
          onChange={(chosen): void => setDraft({ ...choice, sameAddress: chosen })}
        />
      ) : null}
    </div>
  );
}

function Option({
  label,
  help,
  checked,
  onChange,
}: {
  readonly label: string;
  readonly help: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}): ReactNode {
  const checkboxId = useId();
  const helpId = useId();
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={checkboxId}
        className="mt-0.5"
        checked={checked}
        aria-describedby={helpId}
        onChange={(event): void => onChange(event.target.checked)}
      />
      <div>
        <label htmlFor={checkboxId} className="font-medium">
          {label}
        </label>
        <p id={helpId} className="text-muted-foreground">
          {help}
        </p>
      </div>
    </div>
  );
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default CustomerDeleteUnsubscribe;
