import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AdminZoneProps, SubscriberSummary } from '@endora-commerce/contracts';
import { ApiError, useAuth, useSaveParticipant, type SaveParticipantHandlers } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Checkbox } from '@endora-commerce/admin-kit/ui';
import { newsletterClient } from '../api/newsletter-client.js';

interface Choice {
  readonly unsubscribe: boolean;
}

type Read =
  | { readonly phase: 'loading' }
  | { readonly phase: 'none' }
  | { readonly phase: 'failed' }
  | { readonly phase: 'found'; readonly subscribers: readonly SubscriberSummary[] };

/** The state before the operator's answer: the subscription goes on. */
const KEEPS: Choice = { unsubscribe: false };
const STOPS: Choice = { unsubscribe: true };

/** The account's own subscriptions that still receive, or wait to receive, the newsletter. */
async function readSubscriptions(customerAccountId: string): Promise<Read> {
  try {
    const page = await newsletterClient.listSubscribers({ customerAccountId, pageSize: 200 });
    const subscribers = page.items.filter((item) => item.status === 'active' || item.status === 'pending');
    return subscribers.length === 0 ? { phase: 'none' } : { phase: 'found', subscribers };
  } catch (err) {
    // Switched off since the dialog opened: there is nothing to ask.
    if (err instanceof ApiError && err.envelope.error.code === 'MODULE_DISABLED') return { phase: 'none' };
    return { phase: 'failed' };
  }
}

/**
 * `newsletter`'s question in the dialog that deletes a customer
 * (`customer.delete.choices`): should the subscription end with the account.
 *
 * Preselected, and asked only when the account owns an active or pending
 * subscription — by owner, never by address, as the erasure matches them. The
 * dialog writes it after the deletion, through this module's own unsubscribe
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
}: AdminZoneProps<'customer.delete.choices'>): ReactNode {
  const t = useTranslation('newsletter');
  const canRead = useAuth().hasPermission('newsletter:read');
  const checkboxId = useId();
  const helpId = useId();
  const [read, setRead] = useState<Read>({ phase: 'loading' });
  const shown = useRef<Read['phase']>('loading');
  shown.current = read.phase;
  // Unsubscribed already, so a retry names only what is left.
  const done = useRef(new Set<string>());
  const pending = useRef<Promise<Read> | null>(null);

  const handlers = useMemo<SaveParticipantHandlers<Choice>>(
    () => ({
      changeCount: (draft, baseline) => (draft.unsubscribe && !baseline.unsubscribe ? 1 : 0),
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
          for (const { id } of answer.subscribers) {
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
      if (answer.phase !== 'found') setChoice.current(KEEPS);
      setRead(answer);
    });
    return (): void => {
      alive = false;
    };
  }, [customerId, canRead]);

  if (read.phase === 'failed') return <p role="alert">{t('customerDelete.readFailed')}</p>;
  if (read.phase !== 'found') return null;
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={checkboxId}
        className="mt-0.5"
        checked={draft?.unsubscribe ?? true}
        aria-describedby={helpId}
        onChange={(event): void => setDraft(event.target.checked ? STOPS : KEEPS)}
      />
      <div>
        <label htmlFor={checkboxId} className="font-medium">
          {t('customerDelete.label')}
        </label>
        <p id={helpId} className="text-muted-foreground">
          {t('customerDelete.help')}
        </p>
      </div>
    </div>
  );
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default CustomerDeleteUnsubscribe;
