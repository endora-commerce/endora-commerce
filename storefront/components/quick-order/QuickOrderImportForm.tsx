'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { format } from '../../lib/i18n/format';
import { useTranslator } from '../../lib/i18n/translation-overrides';
import { formatCount } from '../../lib/orderMinimum';
import {
  SERVER_ACTION_BODY_BUDGET_BYTES,
  formActionBodyBytes,
  formActionFieldRoom,
} from '../../lib/server-action-body';

/**
 * Issue #3729 — a quick-order import form that measures what it is about to send.
 *
 * The import posts the uploaded file's contents (base64, filled by `FileDropzone`) or the pasted
 * list to a server action, and Next refuses an action body past its 1 MB limit before the action
 * runs, which the buyer saw as Next's generic error. So, before React sends the form, this counts
 * the body as Next's client will send it (`formActionBodyBytes`); past
 * `SERVER_ACTION_BODY_BUDGET_BYTES` it sends nothing and says, in the announced region below the
 * field, how large a file or list may be and that it can be split. The file stays chosen and the
 * text stays typed: nothing on the page is cleared.
 *
 * The limit it names is the room left for `contentField` beside the form's other fields, in KB
 * (1,024 bytes) rounded down, so any file or list it refuses is larger than the figure. A file
 * travels as base64, four characters for every three bytes, so its room is three quarters of the
 * text's.
 *
 * Without JavaScript the form posts as it always did, and Next's own refusal still applies.
 */
export function QuickOrderImportForm({
  action,
  contentField,
  content,
  locale,
  className,
  children,
}: {
  action: (formData: FormData) => void | Promise<void>;
  /** The field that carries what the buyer sends. */
  contentField: string;
  /** Whether that field holds a file's contents as base64 or a pasted list as typed. */
  content: 'file' | 'paste';
  locale: string;
  className?: string;
  children: ReactNode;
}) {
  const t = useTranslator(locale);
  // `attempt` re-mounts the sentence on every refusal, so a second refusal is announced again.
  const [refusal, setRefusal] = useState<{ text: string; attempt: number } | null>(null);

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    const form = event.currentTarget;
    const data = new FormData(form);
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | HTMLInputElement | null;
    if (submitter?.name) data.append(submitter.name, submitter.value);
    const fields = [...data].map(([name, value]): [string, string] => [name, typeof value === 'string' ? value : '']);
    if (formActionBodyBytes(fields) <= SERVER_ACTION_BODY_BUDGET_BYTES) {
      setRefusal(null);
      return;
    }
    event.preventDefault();
    const room = Math.max(0, formActionFieldRoom(fields, contentField));
    const limitBytes = content === 'file' ? 3 * Math.floor(room / 4) : room;
    const text = format(t(content === 'file' ? 'quickOrder.page.fileTooLarge' : 'quickOrder.page.pasteTooLarge'), {
      limit: formatCount(Math.floor(limitBytes / 1024), locale),
    });
    setRefusal((last) => ({ text, attempt: (last?.attempt ?? 0) + 1 }));
  }

  return (
    <form action={action} className={className} onSubmit={onSubmit}>
      {children}
      {/* Mounted before it has anything to say, so the sentence is announced when it comes. */}
      <div role="alert">
        {refusal ? (
          <p key={refusal.attempt} className="b2b-auth__error">
            {refusal.text}
          </p>
        ) : null}
      </div>
    </form>
  );
}
